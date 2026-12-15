import { ActionIcon } from "./ActionIcon";
import { invoke } from "@tauri-apps/api/core";
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { Portal } from "solid-js/web";
import type { AccountSyncStatus, SyncPhase, SyncStatusOutput } from "../../../../bindings/commands";
import { type DaemonState, isCommandError, run } from "./api";
import { firstSyncRunning, notify, setSyncAccounts } from "./state";
import "./styles/sync-status.css";

const phases: Record<SyncPhase, string> = {
  starting: "Starting", folder_tree: "Updating folders", headers: "Downloading messages",
  bodies: "Downloading message bodies", calendar: "Updating calendar", idle: "Polling",
  backoff: "Waiting to retry", auth_required: "Sign-in problem", stopped: "Sync stopped",
};

function problem(a: AccountSyncStatus): string | undefined {
  if (a.phase === "stopped") return phases.stopped;
  if (a.detail && /can.t reach|network error|connection reset/i.test(a.detail)) return "Connection problem";
  if (a.phase === "backoff" || a.phase === "auth_required") return phases[a.phase];
  if (a.errors.length) return "Folder sync failed";
  if (a.detail) return "Sync problem";
}

/** Delta links in provider errors can include very long, opaque mailbox cursors. */
function readable(message: string) {
  return message.replace(/(https?:\/\/[^\s?]+)\?[^\s)]+/gi, "$1");
}

function errorText(e: unknown) {
  return readable(isCommandError(e) ? e.message : String(e));
}

function when(value?: string | null) {
  return value ? new Date(value).toLocaleString() : "-";
}

export function SyncStatus(props: { daemon: DaemonState }) {
  const [data, setData] = createStore<{ snapshot?: SyncStatusOutput }>({});
  const status = () => data.snapshot;
  const [readError, setReadError] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [feedback, setFeedback] = createSignal("");
  let reading = false;

  async function refresh() {
    if (reading) return;
    reading = true;
    try {
      const snapshot = await run("sync.status", {});
      setData("snapshot", reconcile(snapshot, { key: "account" }));
      setSyncAccounts(snapshot.daemon.running ? snapshot.accounts : null);
      setReadError("");
    } catch (e) {
      setReadError(errorText(e));
    } finally {
      reading = false;
    }
  }
  // Every 10 s, or every 3 s while a first sync is downloading so its count moves.
  onMount(() => {
    let timer: number | undefined;
    const tick = () => void refresh().finally(() => {
      timer = window.setTimeout(tick, firstSyncRunning() ? 3000 : 10000);
    });
    tick();
    onCleanup(() => clearTimeout(timer));
  });

  const unavailable = () => !!readError() || !status()?.daemon.running;
  const canCheck = () => !unavailable() && status()?.accounts.some(a =>
    a.phase !== "auth_required" && a.phase !== "backoff" && a.phase !== "stopped");
  const [checking, setChecking] = createSignal(false);
  createEffect(() => {
    if (!checking()) return;
    const until = Date.now() + 120_000;
    let busy = false;
    let stopped = false;
    async function check() {
      if (Date.now() >= until) return setChecking(false);
      if (busy) return;
      busy = true;
      try {
        await invoke("check_inbox");
      } catch (e) {
        if (!stopped) {
          setChecking(false);
          notify(`Couldn't check for mail: ${errorText(e)}`, true);
        }
      } finally {
        busy = false;
      }
    }
    const timer = window.setInterval(check, 2000);
    onCleanup(() => { stopped = true; clearInterval(timer); });
    void check();
  });
  const affected = () => status()?.accounts.filter(a => problem(a)) ?? [];
  function summary() {
    const s = status();
    if (readError()) return "Sync status unavailable";
    if (!s || !s.daemon.running) {
      if (props.daemon.state === "starting") return "Starting sync.";
      return s || props.daemon.state === "unavailable" ? "Background sync isn't running" : "Checking sync.";
    }
    const [first, ...others] = affected();
    if (first) {
      const retryAt = first.next_poll_at && (first.phase === "auth_required" || first.phase === "backoff")
        ? `, retry at ${new Date(first.next_poll_at).toLocaleTimeString()}` : "";
      return `${first.account}: ${problem(first)}${others.length ? ` (+${others.length} more)` : retryAt}`;
    }
    if (!s.accounts.length) return "No accounts yet";
    const downloading = s.accounts.filter(a => !a.first_sync_done);
    if (downloading.length) {
      const [a, ...more] = downloading;
      return `${a!.account}: downloading mail, ${a!.messages.toLocaleString()} messages so far${more.length ? ` (+${more.length} more)` : ""}`;
    }
    return s.accounts.every(a => a.phase === "idle" && a.first_sync_done) ? "No sync errors" : "Syncing.";
  }
  async function retry(account?: string) {
    if (sending()) return;
    setSending(true);
    setFeedback("");
    try {
      await invoke("retry_sync", { account: account ?? null });
      setFeedback(account ? `Retry requested for ${account}.` : "Retry requested for all accounts.");
    } catch (e) {
      setFeedback(`Retry failed: ${errorText(e)}`);
    } finally {
      await refresh();
      setSending(false);
    }
  }

  // An account whose sign-in has lapsed gets a Sign in button beside the summary.
  const signedOut = () => status()?.accounts.find(a => a.phase === "auth_required");
  const [signingIn, setSigningIn] = createSignal(false);
  async function signIn(account: string) {
    setSigningIn(true);
    setFeedback("");
    try {
      await run("auth.login", { account, device_code: false });
      await invoke("retry_sync", { account });
      notify(`${account} is signed in again.`);
    } catch (e) {
      notify(`Couldn't sign in to ${account}: ${errorText(e)}`, true);
    } finally {
      setSigningIn(false);
      await refresh();
    }
  }

  let trigger!: HTMLButtonElement;
  function close() {
    setOpen(false);
    trigger.focus();
  }
  return <>
    <div class="sync-controls">
      <button ref={trigger} class="statusbar-button sync-trigger" classList={{ warn: !!readError() || !!status() && unavailable() || affected().length > 0 }}
        aria-haspopup="dialog" aria-expanded={open()} title="Show sync details"
        onClick={() => { setFeedback(""); setOpen(true); void refresh(); }}>{summary()}</button>
      <button class="statusbar-button sync-refresh" aria-pressed={checking()}
        aria-label="Check for new mail every 2 seconds for 2 minutes"
        title={checking() ? "Stop checking for new mail every 2 seconds" : "Check for new mail every 2 seconds for 2 minutes"}
        disabled={!checking() && !canCheck()} onClick={() => setChecking(!checking())}>
        <ActionIcon name="retry" />
      </button>
    </div>
    <Show when={signedOut()}>{a => <button class="statusbar-button" disabled={signingIn()}
      title={`${a().account} needs you to sign in again`} onClick={() => void signIn(a().account)}>
      {signingIn() ? "Finish signing in in your browser…" : `Sign in to ${a().account}`}</button>}</Show>
    <Show when={open()}><Portal>
      <dialog class="sync-details" role="dialog" aria-modal="true" aria-labelledby="sync-details-title"
        ref={el => queueMicrotask(() => { if (el.isConnected) el.showModal(); })}
        onCancel={e => { e.preventDefault(); close(); }}>
        <header><h2 id="sync-details-title">Sync status</h2>
          <button autofocus onClick={close}><ActionIcon name="close" /> Close</button></header>
        <Show when={readError()}>{message => <p class="warn">Status unavailable: {message()}</p>}</Show>
        <Show when={status() && !status()!.daemon.running || props.daemon.state === "unavailable"}>
          <p class="warn">Familiar's background sync isn't running. Familiar tries to start it again every 30 seconds.</p>
          <Show when={props.daemon.state === "unavailable" && props.daemon.message}>{m => <p class="sync-error">{m()}</p>}</Show>
        </Show>
        <Show when={status()?.daemon.running && firstSyncRunning()}>
          <p>Downloading your mail, newest first. You can close Familiar: sync picks up where it left off.</p>
        </Show>
        <Show when={readError() && status()}><p>Showing the last available account details.</p></Show>
        <For each={status()?.accounts} fallback={<p>{status() ? "No accounts yet." : summary()}</p>}>
          {a => <section><h3>{a.email || a.account}</h3>
            <p classList={{ warn: !!problem(a) }}>{problem(a) ?? phases[a.phase]}</p>
            <Show when={a.detail}>{msg => <p class="sync-error">{readable(msg())}</p>}</Show>
            <dl><dt>Sync phase</dt><dd>{phases[a.phase]}</dd>
              <dt>Last folder sync</dt><dd>{when(a.last_synced_at)}</dd>
              <dt>{a.phase === "backoff" || a.phase === "auth_required" ? "Next retry" : "Next poll"}</dt><dd>{when(a.next_poll_at)}</dd>
              <dt>Local mail</dt><dd>{a.messages.toLocaleString()} messages in {a.folders} folders</dd>
              <dt>Bodies awaiting download</dt><dd>{a.bodies_missing.toLocaleString()}</dd>
            </dl>
            <Show when={a.errors.length}><details><summary>Folder errors ({a.errors.length})</summary>
              <ul><For each={a.errors}>{err => <li>{err.resource} - {readable(err.message)}</li>}</For></ul>
            </details></Show>
            <button disabled={sending() || unavailable()} aria-label={`Retry sync for ${a.email || a.account}`} onClick={() => void retry(a.account)}><ActionIcon name="retry" /> Retry now</button>
          </section>}
        </For>
        <footer class="dialog-actions">
          <span class="apart" role="status">{feedback()}</span>
          <button classList={{ primary: !unavailable() }} disabled={sending() || unavailable() || !status()?.accounts.length} onClick={() => void retry()}><ActionIcon name="retry" /> Retry all accounts</button>
          <Show when={unavailable()}><button class="primary" onClick={() => void refresh()}><ActionIcon name="retry" /> Check status again</button></Show>
        </footer>
      </dialog>
    </Portal></Show>
  </>;
}
