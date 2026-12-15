// SPDX-License-Identifier: MIT OR Apache-2.0
//! Answers requests from `fam` and the GUI.
//!
//! Requests that change the store (pin, on-demand body fetch) run here, not
//! in the account's engine, so they are not held up by a long first sync.
//! They share the one writer, a transaction at a time, and the account's
//! Graph scheduler at user priority, which goes ahead of background sync.

use std::collections::HashMap;
use std::sync::Arc;

use familiar_core::daemon::{
    AccountFailure, CheckParams, CheckReport, DaemonStatus, FetchBodyParams, FetchBodyResult,
    GraphGetParams, METHOD_CHECK, METHOD_FETCH_BODY, METHOD_GRAPH_GET, METHOD_OPS_CANCEL,
    METHOD_OPS_LIST, METHOD_OPS_RETRY, METHOD_OPS_SUBMIT, METHOD_OPS_WAIT, METHOD_PIN,
    METHOD_SEARCH_ONLINE, METHOD_STATUS, METHOD_STOP, METHOD_SYNC_INBOX, METHOD_SYNC_NOW,
    OpIdParams, OpsListParams, PinParams, PinResult, SearchOnlineParams, SearchOnlineResult,
    SyncNowParams,
};
use familiar_core::ops::{OpView, SubmitParams, WaitParams, WriteOutput, WriteRequest};
use familiar_core::{CommandError, ErrorKind};
use familiar_provider_graph::{Error as GraphError, MailApi, Priority};
use familiar_search::OnlineHit;
use familiar_store::{AccountId, BodyRef, FolderId, Message, MessageId, Reader, SharedWriter};
use familiar_store::{OpId, OpState};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::engine::AccountShared;
use crate::policy::{Clock, SyncPolicy};

/// One account as the request handlers see it.
pub struct AccountHandle {
    /// Its key in `config.toml`.
    pub key: String,
    /// Reads for on-demand fetches (shares the engine's scheduler).
    pub api: AccountApi,
    /// Live status and wake-up.
    pub shared: Arc<AccountShared>,
    /// Wakes the account's op runner.
    pub ops_wake: Arc<tokio::sync::Notify>,
}

/// An account's provider reads.
#[derive(Clone, Debug)]
pub enum AccountApi {
    /// Microsoft Graph.
    Graph(MailApi),
    /// Gmail.
    Gmail(familiar_provider_gmail::GmailApi),
}

/// Everything a request can touch.
pub struct Service {
    pub(crate) w: SharedWriter,
    pub(crate) accounts: HashMap<AccountId, AccountHandle>,
    pub(crate) policy: Arc<SyncPolicy>,
    pub(crate) clock: Clock,
    pub(crate) started_at: i64,
    pub(crate) shutdown: watch::Sender<bool>,
    pub(crate) signals: Arc<crate::ops::OpSignals>,
    pub(crate) agent: crate::AgentGrants,
}

/// Maps a provider error to the command error kind (and exit code) it means.
pub fn command_error(e: GraphError) -> CommandError {
    let kind = match &e {
        GraphError::Network(_) => ErrorKind::Offline,
        GraphError::Auth(_) => ErrorKind::AuthRequired,
        GraphError::Throttled { .. } => ErrorKind::Throttled,
        GraphError::NotFound(_) => ErrorKind::NotFound,
        GraphError::Graph { status: 403, .. } => ErrorKind::PermissionDenied,
        GraphError::Graph { .. } | GraphError::Decode(_) | GraphError::SyncStateGone(_) => {
            ErrorKind::Server
        }
        GraphError::Store(_) => ErrorKind::Internal,
    };
    CommandError::new(kind, e.to_string())
}

pub(crate) fn store_error(e: familiar_store::Error) -> CommandError {
    match e {
        familiar_store::Error::NotFound(m) => CommandError::new(ErrorKind::NotFound, m),
        e => CommandError::internal(format!("store: {e}")),
    }
}

fn params<T: DeserializeOwned>(v: Value) -> Result<T, CommandError> {
    let v = if v.is_null() { json!({}) } else { v };
    serde_json::from_value(v).map_err(|e| CommandError::usage(format!("bad params: {e}")))
}

fn to_value<T: serde::Serialize>(v: &T) -> Result<Value, CommandError> {
    serde_json::to_value(v).map_err(|e| CommandError::internal(e.to_string()))
}

impl Service {
    /// Runs `f` in one store transaction, keeping its command error.
    fn write<T>(
        &self,
        f: impl FnOnce(&familiar_store::WriteTx<'_>) -> Result<T, CommandError>,
    ) -> Result<T, CommandError> {
        familiar_core::ops::with_tx(&mut self.w.clone(), f)
    }

    fn wake_runners(&self) {
        for a in self.accounts.values() {
            a.ops_wake.notify_one();
        }
    }

    fn key_of(&self, id: AccountId) -> String {
        self.accounts
            .get(&id)
            .map(|a| a.key.clone())
            .unwrap_or_else(|| format!("account {}", id.0))
    }

    /// `ops.submit`.
    pub fn ops_submit(&self, p: SubmitParams) -> Result<WriteOutput, CommandError> {
        let grants = if familiar_core::agent::is_agent(&p.source) {
            self.agent.get()
        } else {
            familiar_core::agent::Grants::default()
        };
        let out = match self.write(|tx| familiar_core::ops::submit(tx, &p, &grants)) {
            Err(e) if e.kind == ErrorKind::PermissionDenied => {
                self.write(|tx| familiar_core::ops::record_denied(tx, &p, &grants))?;
                return Err(e);
            }
            r => r?,
        };
        if !out.dry_run {
            self.wake_runners();
        }
        Ok(out)
    }

    /// Moves messages whose snooze is up out of Snoozed to the Inbox,
    /// marked unread, and wakes the op runners. Returns how many came back. A
    /// snooze that can't be undone (no Inbox, say) is logged and dropped,
    /// leaving the message in Snoozed.
    pub fn return_due_snoozes(&self) -> usize {
        let due = match self.w.clone().write(|t| t.due_snoozes((self.clock)())) {
            Ok(d) => d,
            Err(e) => {
                crate::log(&format!("snooze: {e}"));
                return 0;
            }
        };
        let mut n = 0;
        for s in due {
            let p = SubmitParams {
                request: WriteRequest::Unsnooze {
                    messages: vec![s.message.0],
                    mark_unread: true,
                },
                source: "famd".into(),
                dry_run: false,
            };
            let grants = familiar_core::agent::Grants::default();
            match self.write(|tx| familiar_core::ops::submit(tx, &p, &grants)) {
                Ok(_) => n += 1,
                Err(e) => {
                    crate::log(&format!(
                        "snooze: message {} can't come back: {}",
                        s.message.0, e.message
                    ));
                    let _ = self.w.clone().write(|t| t.take_snooze(s.message));
                }
            }
        }
        if n > 0 {
            crate::log(&format!("snooze: {n} message(s) back"));
            self.wake_runners();
        }
        n
    }

    /// `ops.wait`: until every op is done, failed or gone, or the timeout.
    pub async fn ops_wait(&self, p: WaitParams) -> Result<Vec<OpView>, CommandError> {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(p.timeout_secs);
        let mut rx = self.signals.changed.subscribe();
        loop {
            rx.borrow_and_update();
            let r = Reader::open(&self.w.paths().root).map_err(store_error)?;
            let mut views = Vec::new();
            let mut open = false;
            for id in &p.ops {
                if let Some(op) = r.op(OpId(*id)).map_err(store_error)? {
                    open |= matches!(op.state, OpState::Pending | OpState::InFlight);
                    views.push(familiar_core::ops::view(&op, &self.key_of(op.account)));
                }
            }
            if !open {
                return Ok(views);
            }
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => {
                    return Err(CommandError::new(
                        ErrorKind::Offline,
                        format!("ops still queued after {}s; they will be sent when the server can be reached (fam ops list)", p.timeout_secs),
                    ));
                }
                r = rx.changed() => {
                    if r.is_err() {
                        return Ok(views);
                    }
                }
            }
        }
    }

    /// `ops.list`.
    pub fn ops_list(&self, p: OpsListParams) -> Result<Vec<OpView>, CommandError> {
        let r = Reader::open(&self.w.paths().root).map_err(store_error)?;
        // Ops are stamped with the system clock by the store, not the
        // engine's (which tests pin), so compare with that; 0 lists none done.
        let since = if p.done_within_secs <= 0 {
            i64::MAX
        } else {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_secs() as i64)
                - p.done_within_secs
        };
        let limit = if p.limit == 0 { 100 } else { p.limit };
        Ok(r.recent_ops(since, limit)
            .map_err(store_error)?
            .iter()
            .map(|o| familiar_core::ops::view(o, &self.key_of(o.account)))
            .collect())
    }

    /// Runs one request.
    pub async fn handle(&self, method: &str, p: Value) -> Result<Value, CommandError> {
        match method {
            familiar_core::commands::contact_book::METHOD_CONTACT_WRITE => {
                to_value(&self.contact_write(params(p)?).await?)
            }
            METHOD_STATUS => to_value(&self.status()),
            METHOD_PIN => to_value(&self.pin(params(p)?).await?),
            METHOD_FETCH_BODY => to_value(&self.fetch_body(params(p)?).await?),
            METHOD_SEARCH_ONLINE => to_value(&self.search_online(params(p)?).await?),
            METHOD_SYNC_INBOX => {
                for account in self.accounts.values() {
                    account.shared.inbox.notify_one();
                }
                Ok(json!({}))
            }
            METHOD_SYNC_NOW => {
                let p: SyncNowParams = params(p)?;
                let mut found = false;
                for a in self.accounts.values() {
                    if p.account.as_deref().is_none_or(|k| k == a.key) {
                        a.shared.sync_now();
                        found = true;
                    }
                }
                if !found {
                    return Err(CommandError::new(
                        ErrorKind::NotFound,
                        format!("famd is not syncing an account {:?}", p.account),
                    ));
                }
                Ok(json!({}))
            }
            METHOD_CHECK => to_value(&self.check(params(p)?).await?),
            METHOD_OPS_SUBMIT => to_value(&self.ops_submit(params(p)?)?),
            METHOD_OPS_WAIT => to_value(&self.ops_wait(params(p)?).await?),
            METHOD_OPS_LIST => to_value(&self.ops_list(params(p)?)?),
            METHOD_OPS_RETRY => {
                let p: OpIdParams = params(p)?;
                let done = self.write(|tx| familiar_core::ops::retry(tx, OpId(p.id)))?;
                self.wake_runners();
                to_value(&done)
            }
            METHOD_OPS_CANCEL => {
                let p: OpIdParams = params(p)?;
                let done = self.write(|tx| familiar_core::ops::cancel(tx, OpId(p.id)))?;
                self.signals.changed.send_modify(|n| *n += 1);
                to_value(&done)
            }
            METHOD_GRAPH_GET => self.graph_get(params(p)?).await,
            METHOD_STOP => {
                let _ = self.shutdown.send(true);
                Ok(json!({}))
            }
            m => Err(CommandError::usage(format!("famd has no method {m:?}"))),
        }
    }

    /// `graph.get` (`fam api`): one GET with the account's token, at user
    /// priority on its scheduler, so throttling and token refresh behave as
    /// they do for sync. Only GET exists; writes come with the op queue.
    pub async fn graph_get(&self, p: GraphGetParams) -> Result<Value, CommandError> {
        let mut keys: Vec<&str> = self.accounts.values().map(|a| a.key.as_str()).collect();
        keys.sort_unstable();
        let handle = match p.account.as_deref() {
            Some(k) => self.accounts.values().find(|a| a.key == k).ok_or_else(|| {
                CommandError::new(
                    ErrorKind::NotFound,
                    format!("famd is not syncing an account {k:?}"),
                )
            })?,
            None => {
                let mut all = self.accounts.values();
                match (all.next(), all.next()) {
                    (Some(a), None) => a,
                    (None, _) => {
                        return Err(CommandError::new(
                            ErrorKind::NotFound,
                            "famd is not syncing any account",
                        ));
                    }
                    _ => {
                        return Err(CommandError::usage(format!(
                            "say which account with --account ({})",
                            keys.join(", ")
                        )));
                    }
                }
            }
        };
        let got = match &handle.api {
            AccountApi::Graph(api) => api.client().get(&p.path, Priority::User, &[]).await,
            AccountApi::Gmail(api) => {
                // `fam api` paths can name the whole Gmail path or just the
                // part under the signed-in user.
                let path = p.path.strip_prefix("/gmail/v1/users/me").unwrap_or(&p.path);
                api.client().get(path, Priority::User).await
            }
        };
        got.map_err(|e| match e {
            // A malformed request is the caller's mistake, not the server's.
            GraphError::Graph { status: 400, .. } => {
                CommandError::usage(format!("the server rejected the request: {e}"))
            }
            e => command_error(e),
        })
    }

    /// `daemon.status`.
    pub fn status(&self) -> DaemonStatus {
        let mut accounts: Vec<_> = self
            .accounts
            .values()
            .map(|a| a.shared.snapshot())
            .collect();
        accounts.sort_by(|a, b| a.account.cmp(&b.account));
        DaemonStatus {
            version: env!("CARGO_PKG_VERSION").to_string(),
            pid: std::process::id(),
            started_at: self.started_at,
            accounts,
        }
    }

    /// `sync.check`: compares the store with the server for each account
    /// (or one) and reports drift. Reads only.
    pub async fn check(&self, p: CheckParams) -> Result<CheckReport, CommandError> {
        let mut targets: Vec<(&AccountId, &AccountHandle)> = self
            .accounts
            .iter()
            .filter(|(_, a)| p.account.as_deref().is_none_or(|k| k == a.key))
            .collect();
        if targets.is_empty() {
            return Err(CommandError::new(
                ErrorKind::NotFound,
                format!("famd is not syncing an account {:?}", p.account),
            ));
        }
        targets.sort_by(|a, b| a.1.key.cmp(&b.1.key));
        let rules = crate::check::Rules::new(&self.policy, (self.clock)());
        let mut accounts = Vec::new();
        let named = p.account.is_some();
        for (id, a) in targets {
            let api = match &a.api {
                AccountApi::Graph(api) => api,
                AccountApi::Gmail(_) if named => {
                    return Err(CommandError::usage(format!(
                        "{}: the consistency check doesn't cover Gmail accounts yet",
                        a.key
                    )));
                }
                AccountApi::Gmail(_) => continue,
            };
            accounts.push(
                crate::check::check_account(crate::check::CheckRun {
                    key: &a.key,
                    account: *id,
                    api,
                    shared: &a.shared,
                    root: &self.w.paths().root,
                    rules,
                    settle: !p.no_settle,
                    limit: p.limit.unwrap_or(crate::check::DEFAULT_LIMIT),
                })
                .await?,
            );
        }
        Ok(CheckReport {
            clean: accounts.iter().all(|a| a.drift_total == 0),
            accounts,
        })
    }

    fn message(&self, id: i64) -> Result<(Message, &AccountHandle), CommandError> {
        let r = Reader::open(&self.w.paths().root).map_err(store_error)?;
        let m = r
            .message(MessageId(id))
            .map_err(store_error)?
            .ok_or_else(|| CommandError::new(ErrorKind::NotFound, format!("message {id}")))?;
        let acc = self.accounts.get(&m.account).ok_or_else(|| {
            CommandError::new(
                ErrorKind::NotFound,
                format!("message {id} belongs to an account famd isn't syncing"),
            )
        })?;
        Ok((m, acc))
    }

    async fn download(&self, acc: &AccountHandle, m: &Message) -> Result<BodyRef, CommandError> {
        let api = match &acc.api {
            AccountApi::Graph(api) => api,
            AccountApi::Gmail(api) => {
                let raw = api
                    .raw(&m.remote_id, Priority::User)
                    .await
                    .map_err(command_error)?;
                let mut w = self.w.clone();
                return familiar_provider_gmail::store_body(&mut w, m.id, &raw)
                    .map_err(command_error);
            }
        };
        let body = api
            .body(&m.remote_id, Priority::User)
            .await
            .map_err(command_error)?;
        let is_html = body.is_html();
        let id = m.id;
        self.w
            .write(|tx| {
                let hash = tx.put_body(body.content.as_bytes())?;
                let r = BodyRef { hash, is_html };
                tx.set_body(id, Some(r))?;
                Ok(r)
            })
            .map_err(store_error)
    }

    fn outside_window(&self, m: &Message) -> bool {
        m.received_at < self.policy.window_start((self.clock)())
    }

    /// `mail.pin`.
    pub async fn pin(&self, p: PinParams) -> Result<PinResult, CommandError> {
        let (m, acc) = self.message(p.message)?;
        let id = m.id;
        let mut fetched = false;
        if p.pinned {
            if m.body.is_none() {
                self.download(acc, &m).await?;
                fetched = true;
            }
            self.w
                .write(|tx| {
                    tx.set_body_pinned(id, true)?;
                    tx.mark_body_cached(id, None)
                })
                .map_err(store_error)?;
        } else {
            // An unpinned body outside the window joins the cache rather
            // than vanishing at once.
            let cache_at = (m.body.is_some() && self.outside_window(&m)).then(|| (self.clock)());
            self.w
                .write(|tx| {
                    tx.set_body_pinned(id, false)?;
                    if cache_at.is_some() {
                        tx.mark_body_cached(id, cache_at)?;
                    }
                    Ok(())
                })
                .map_err(store_error)?;
            self.trim_cache()?;
        }
        Ok(PinResult {
            message: p.message,
            pinned: p.pinned,
            has_body: fetched || m.body.is_some(),
            fetched,
        })
    }

    /// `mail.fetch_body`: a body opened outside the window goes into the
    /// size-limited cache.
    pub async fn fetch_body(&self, p: FetchBodyParams) -> Result<FetchBodyResult, CommandError> {
        let (m, acc) = self.message(p.message)?;
        let id = m.id;
        let cacheable = !m.body_pinned && self.outside_window(&m);
        let now = (self.clock)();
        if m.body.is_some() {
            if m.body_cached_at.is_some() {
                // Used again: the cache evicts least recently used first.
                self.w
                    .write(|tx| tx.mark_body_cached(id, Some(now)))
                    .map_err(store_error)?;
            }
            return Ok(FetchBodyResult {
                message: p.message,
                fetched: false,
                cached: m.body_cached_at.is_some(),
            });
        }
        if cacheable && self.policy.older_bodies == familiar_config::model::OlderBodies::None {
            return Err(CommandError::new(
                ErrorKind::PermissionDenied,
                "sync.older_bodies is \"none\": bodies older than the window are not downloaded",
            ));
        }
        self.download(acc, &m).await?;
        if cacheable {
            self.w
                .write(|tx| tx.mark_body_cached(id, Some(now)))
                .map_err(store_error)?;
            self.trim_cache()?;
        }
        Ok(FetchBodyResult {
            message: p.message,
            fetched: true,
            cached: cacheable,
        })
    }

    fn trim_cache(&self) -> Result<(), CommandError> {
        let limit = i64::try_from(self.policy.cache_limit).unwrap_or(i64::MAX);
        self.w
            .write(|tx| tx.evict_cached_bodies(limit))
            .map_err(store_error)?;
        Ok(())
    }

    /// `mail.search_online`: Graph `$search` on each account (or those
    /// named), at user priority. Results are matched to local headers where
    /// they exist; nothing is written. A failure in one account is reported
    /// for that account and the others still answer.
    pub async fn search_online(
        &self,
        p: SearchOnlineParams,
    ) -> Result<SearchOnlineResult, CommandError> {
        let r = Reader::open(&self.w.paths().root).map_err(store_error)?;
        let mut targets: Vec<(AccountId, &AccountHandle, String)> = Vec::new();
        for acc in r.accounts().map_err(store_error)? {
            let Some(h) = self.accounts.get(&acc.id) else {
                continue;
            };
            let named = p.accounts.is_empty()
                || p.accounts.iter().any(|n| {
                    n.eq_ignore_ascii_case(&acc.key) || n.eq_ignore_ascii_case(&acc.email)
                });
            if named {
                targets.push((acc.id, h, acc.key));
            }
        }
        targets.sort_by(|a, b| a.2.cmp(&b.2));
        let limit = p.limit.clamp(1, familiar_search::online::MAX_ONLINE);
        // One account after another: there are only a few, and each search
        // is one or two requests.
        let mut answers = Vec::new();
        for (id, h, key) in &targets {
            let found = match &h.api {
                AccountApi::Graph(api) => search_account(api, &p.kql, limit).await.map(|msgs| {
                    msgs.into_iter()
                        .map(|g| {
                            let folder = g.parent_folder_id.clone();
                            (g.to_new_message(*id, FolderId(0)), folder)
                        })
                        .collect::<Vec<_>>()
                }),
                AccountApi::Gmail(api) => match &p.gmail_q {
                    Some(q) => api.search(q, limit, Priority::User).await.map(|msgs| {
                        let folders: std::collections::HashSet<String> = r
                            .folders(*id)
                            .map(|f| f.into_iter().map(|f| f.remote_id).collect())
                            .unwrap_or_default();
                        msgs.iter()
                            .map(|g| {
                                let folder =
                                    familiar_provider_gmail::primary_label(&g.label_ids, &folders)
                                        .to_string();
                                (
                                    familiar_provider_gmail::to_new_message(g, *id, FolderId(0)),
                                    Some(folder),
                                )
                            })
                            .collect()
                    }),
                    None => Ok(Vec::new()),
                },
            };
            answers.push(found.map(|found| (*id, key.clone(), found)));
        }
        let mut out = SearchOnlineResult::default();
        for (i, a) in answers.into_iter().enumerate() {
            let key = targets[i].2.clone();
            match a {
                Ok((account, key, msgs)) => {
                    out.searched.push(key.clone());
                    for (n, parent) in msgs {
                        let local = r
                            .message_by_remote(account, &n.remote_id)
                            .map_err(store_error)?;
                        let folder = match &parent {
                            Some(f) => r
                                .folder_by_remote(account, f)
                                .map_err(store_error)?
                                .map(|f| f.id.0),
                            None => None,
                        }
                        .or(local.as_ref().map(|m| m.folder.0));
                        out.hits.push(OnlineHit {
                            account: key.clone(),
                            remote_id: n.remote_id.clone(),
                            local_id: local.as_ref().map(|m| m.id.0),
                            folder_id: folder,
                            subject: n.subject,
                            from_name: n.from.name,
                            from_addr: n.from.addr,
                            received_at: n.received_at,
                            is_read: n.is_read,
                            is_flagged: n.is_flagged,
                            has_attachments: n.has_attachments,
                            preview: n.preview,
                            body_local: local.as_ref().is_some_and(|m| m.body.is_some()),
                        });
                    }
                }
                Err(e) => {
                    let e = command_error(e);
                    out.failures.push(AccountFailure {
                        account: key,
                        kind: e.kind,
                        message: e.message,
                    });
                }
            }
        }
        out.hits
            .sort_by(|a, b| (b.received_at, &b.remote_id).cmp(&(a.received_at, &a.remote_id)));
        Ok(out)
    }
}

/// Up to `limit` server results for one mailbox, following next links.
async fn search_account(
    api: &MailApi,
    kql: &str,
    limit: usize,
) -> Result<Vec<familiar_provider_graph::GraphMessage>, GraphError> {
    let mut found = Vec::new();
    let mut link: Option<String> = None;
    loop {
        let page = api
            .search_page(kql, limit.min(250), link.as_deref(), Priority::User)
            .await?;
        found.extend(page.items);
        match page.next_link {
            Some(n) if found.len() < limit => link = Some(n),
            _ => break,
        }
    }
    found.truncate(limit);
    Ok(found)
}
