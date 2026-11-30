// SPDX-License-Identifier: MIT OR Apache-2.0
//! The Get started checklist (onboarding WP OB.6) and the signature and alias
//! editors behind it (WP OB.7).
//!
//! Each item's tick comes from config.toml, so a hand edit ticks it too. What
//! can't be read from the config (dismissed, ticked by hand, tips shown) is UI
//! state, kept in `onboarding.json` in the data folder rather than in the
//! config.

use familiar_config::ConfigDocument;
use familiar_config::edit::{EditError, SignatureKind};
use familiar_core::CommandError;
use familiar_core::daemon::DaemonPaths;
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;

/// What the checklist needs to know about one account.
#[derive(Debug, Serialize)]
pub struct AccountFacts {
    /// Its name in config.toml.
    pub name: String,
    /// Its address.
    pub email: String,
    /// `microsoft` or `gmail`.
    pub provider: &'static str,
    /// The signature for new messages, as HTML.
    pub signature_new: Option<String>,
    /// The signature for replies and forwards, as HTML.
    pub signature_reply: Option<String>,
    /// Other addresses it sends from.
    pub aliases: Vec<String>,
    /// The Processed folder, when set.
    pub processed_folder: Option<String>,
    /// Whether "Check for spam or scam" is on.
    pub spam_check: bool,
}

/// The answer to `get_started_facts`.
#[derive(Debug, Serialize)]
pub struct Facts {
    /// The configured accounts.
    pub accounts: Vec<AccountFacts>,
    /// `[[hooks]]` has at least one entry.
    pub hooks: bool,
    /// config.toml has an `[agent]` table.
    pub agent_section: bool,
    /// Claude Code or Codex is on PATH, so the spam check can run.
    pub ai_tool: bool,
}

fn config_path() -> Result<PathBuf, CommandError> {
    familiar_config::paths::resolve(None)
        .map(|(p, _)| p)
        .ok_or_else(|| CommandError::internal("no home folder to look for config.toml in"))
}

/// Reads the facts the Get started items tick from.
#[tauri::command]
pub async fn get_started_facts() -> Result<Facts, CommandError> {
    tauri::async_runtime::spawn_blocking(facts)
        .await
        .map_err(|e| CommandError::internal(format!("get started task failed: {e}")))?
}

fn facts() -> Result<Facts, CommandError> {
    let path = config_path()?;
    let config = familiar_config::load(&path).map_err(|e| CommandError::internal(e.to_string()))?;
    let agent_section = ConfigDocument::open(&path)
        .map(|d| d.contains(&["agent"]))
        .unwrap_or(false);
    Ok(Facts {
        accounts: config
            .accounts
            .iter()
            .map(|(name, a)| AccountFacts {
                name: name.clone(),
                email: a.email.clone(),
                provider: match a.provider {
                    familiar_config::Provider::Graph => "microsoft",
                    familiar_config::Provider::Gmail => "gmail",
                },
                signature_new: a.signature.as_ref().and_then(|s| s.new.clone()),
                signature_reply: a.signature.as_ref().and_then(|s| s.reply.clone()),
                aliases: a.aliases.clone(),
                processed_folder: a.processed_folder.clone(),
                spam_check: a.spam_check,
            })
            .collect(),
        hooks: !config.hooks.is_empty(),
        agent_section,
        ai_tool: familiar_core::ai::pick("auto").is_some(),
    })
}

/// Changes one account setting the checklist offers. `value` null removes it.
/// Keys: `signature.new`, `signature.reply`, `aliases`, `processed_folder`,
/// `spam_check`. The edit is refused if the config would no longer be valid.
#[tauri::command]
pub fn set_account_setting(account: String, key: String, value: Value) -> Result<(), String> {
    let path = config_path().map_err(|e| e.message)?;
    ConfigDocument::update(&path, |doc| {
        edit_account(doc, &account, &key, value)?;
        let problems: Vec<String> = doc.check().errors().map(|p| p.to_string()).collect();
        if problems.is_empty() {
            Ok(())
        } else {
            Err(EditError(problems.join("; ")))
        }
    })
    .map_err(|e| e.to_string())
}

fn edit_account(
    doc: &mut ConfigDocument,
    account: &str,
    key: &str,
    value: Value,
) -> Result<(), EditError> {
    if !doc.contains(&["accounts", account]) {
        return Err(EditError(format!("no account called `{account}`")));
    }
    let signature = |kind: &str| match kind {
        "new" => SignatureKind::New,
        _ => SignatureKind::Reply,
    };
    match (key, value) {
        ("signature.new" | "signature.reply", Value::String(html)) if !html.trim().is_empty() => {
            doc.set_signature(account, signature(&key[10..]), &html)
        }
        ("signature.new" | "signature.reply", Value::Null | Value::String(_)) => {
            doc.remove(&["accounts", account, "signature", &key[10..]]);
            if !doc.contains(&["accounts", account, "signature", "new"])
                && !doc.contains(&["accounts", account, "signature", "reply"])
            {
                doc.remove(&["accounts", account, "signature"]);
            }
            Ok(())
        }
        ("aliases", Value::Array(list)) if !list.is_empty() => {
            let list: Vec<String> = list
                .into_iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect();
            doc.set_serialized(&["accounts", account, "aliases"], &list)
        }
        ("processed_folder", Value::String(folder)) if !folder.is_empty() => {
            doc.set(&["accounts", account, "processed_folder"], folder.as_str())
        }
        ("spam_check", Value::Bool(true)) => doc.set(&["accounts", account, "spam_check"], true),
        ("aliases" | "processed_folder" | "spam_check", _) => {
            doc.remove(&["accounts", account, key]);
            Ok(())
        }
        _ => Err(EditError(format!("`{key}` can't be set here"))),
    }
}

fn state_path() -> Result<PathBuf, String> {
    Ok(DaemonPaths::resolve()
        .map_err(|e| e.message)?
        .data_dir
        .join("onboarding.json"))
}

/// The checklist's UI state from `onboarding.json`, or `{}` when there is none.
#[tauri::command]
pub fn onboarding_ui_state() -> Value {
    state_path()
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// Saves the checklist's UI state to `onboarding.json`.
#[tauri::command]
pub fn save_onboarding_ui_state(state: Value) -> Result<(), String> {
    let path = state_path()?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&state).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CONFIG: &str = r#"version = 1

[accounts.hotmail]
email = "me@hotmail.com"
tenant = "consumers"
"#;

    fn edited(key: &str, value: Value) -> String {
        let mut doc = ConfigDocument::parse(CONFIG).unwrap();
        edit_account(&mut doc, "hotmail", key, value).unwrap();
        assert_eq!(doc.check().errors().count(), 0, "{doc}");
        doc.to_string()
    }

    #[test]
    fn signatures_are_set_and_removed() {
        let text = edited("signature.new", json!("<p>Marc</p>"));
        let config = familiar_config::check(&text).config.unwrap();
        let sig = config.accounts["hotmail"].signature.clone().unwrap();
        assert_eq!(sig.new.as_deref().map(str::trim), Some("<p>Marc</p>"));
        let mut doc = ConfigDocument::parse(&text).unwrap();
        edit_account(&mut doc, "hotmail", "signature.new", Value::Null).unwrap();
        assert!(
            !doc.contains(&["accounts", "hotmail", "signature"]),
            "{doc}"
        );
    }

    #[test]
    fn aliases_folder_and_spam_check() {
        let text = edited("aliases", json!(["me@outlook.com", " "]));
        assert!(text.contains(r#"aliases = ["me@outlook.com"]"#), "{text}");
        let text = edited("processed_folder", json!("Processed"));
        assert!(text.contains(r#"processed_folder = "Processed""#), "{text}");
        let text = edited("spam_check", json!(true));
        assert!(text.contains("spam_check = true"), "{text}");
        let mut doc = ConfigDocument::parse(&text).unwrap();
        edit_account(&mut doc, "hotmail", "spam_check", json!(false)).unwrap();
        assert!(!doc.to_string().contains("spam_check"));
    }

    #[test]
    fn other_keys_and_accounts_are_refused() {
        let mut doc = ConfigDocument::parse(CONFIG).unwrap();
        assert!(edit_account(&mut doc, "hotmail", "tenant", json!("x")).is_err());
        assert!(edit_account(&mut doc, "work", "aliases", json!(["a@b.c"])).is_err());
    }
}
