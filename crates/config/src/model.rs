// SPDX-License-Identifier: MIT OR Apache-2.0
//! The typed shape of `config.toml`. Unknown keys are errors, so a typo is
//! reported instead of silently ignored.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The config file format version this build reads.
pub const CURRENT_VERSION: u32 = 1;

/// The whole of `config.toml`.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    /// File format version. Must be 1.
    pub version: u32,
    /// App-wide settings.
    #[serde(default)]
    pub app: App,
    /// Desktop display and navigation preferences.
    #[serde(default)]
    pub desktop: Desktop,
    /// Folder preferences by account key and provider folder ID.
    #[serde(default)]
    pub folders: BTreeMap<String, BTreeMap<String, FolderPref>>,
    /// Message reading preferences.
    #[serde(default)]
    pub reading: Reading,
    /// Mail accounts by short name (the name used with `--account`).
    #[serde(default)]
    pub accounts: BTreeMap<String, Account>,
    /// Calendar settings.
    #[serde(default)]
    pub calendar: Calendar,
    /// What is kept on this device.
    #[serde(default)]
    pub sync: Sync,
    /// Saved searches shown as smart folders.
    #[serde(default)]
    pub views: Vec<View>,
    /// Mail rules, in the order they run.
    #[serde(default)]
    pub rules: Vec<Rule>,
    /// Single-key shortcuts: action name to key.
    #[serde(default)]
    pub keys: BTreeMap<String, String>,
    /// What agent sessions (CLI or MCP) may do.
    #[serde(default)]
    pub agent: Agent,
    /// An AI tool on this computer that finds events in emails.
    #[serde(default)]
    pub ai: Ai,
    /// Scripts famd runs when something happens, such as new mail.
    #[serde(default)]
    pub hooks: Vec<Hook>,
}

/// Desktop preferences. Missing keys use the desktop defaults.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Desktop {
    /// Custom accent as a six-digit hex colour.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    /// Glow around the icon and active controls.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub neon: Option<bool>,
    /// Folder and message list pane widths in pixels.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub panes: Option<PaneWidths>,
    /// Collapsed account and folder keys.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collapsed: Option<Vec<String>>,
    /// Calendar display mode.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calendar_view: Option<CalendarView>,
    /// Calendars disabled in Configure, by account and provider ID.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_calendars: Option<Vec<String>>,
    /// Calendars whose events are hidden with the sidebar pill.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muted_calendars: Option<Vec<String>>,
    /// Preferred calendar for each sender.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_calendars: Option<BTreeMap<String, SenderCalendar>>,
    /// Message list sort order.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort: Option<ListSort>,
    /// Only show unread messages.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unread_only: Option<bool>,
    /// Show the day panel beside mail.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub day_panel_open: Option<bool>,
    /// Address a new message is sent from: an account's address or one of
    /// its aliases. Replies keep the address they were sent to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_from: Option<String>,
}

/// Resizable pane widths in pixels.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PaneWidths {
    /// Folder pane width.
    pub folders: u32,
    /// Message list width.
    pub list: u32,
}

/// Full calendar display modes.
#[allow(missing_docs)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum CalendarView {
    Day,
    #[serde(rename = "3-day")]
    ThreeDay,
    Week,
    Fortnight,
    Month,
    Agenda,
}

/// Message list sort order.
#[allow(missing_docs)]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ListSort {
    Newest,
    Oldest,
    From,
    Subject,
}

/// Calendar used when adding an event from a sender.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SenderCalendar {
    /// Account key.
    pub account: String,
    /// Display name, also used when importing old preferences.
    pub name: String,
    /// Stable provider ID if known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_id: Option<String>,
}

/// Reading preferences.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Reading {
    /// Addresses whose remote images may load automatically.
    pub image_senders: std::collections::BTreeSet<String>,
}

/// One folder's display preferences.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct FolderPref {
    /// Colour in the folder pane.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Show in the pinned list.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// Position among siblings.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<u32>,
    /// Position among pinned folders.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin_order: Option<u32>,
}

/// `[app]`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct App {
    /// The Microsoft app (client) ID. Public, not a secret. Defaults to Familiar's own.
    pub client_id: Option<String>,
    /// Colour theme.
    #[serde(default)]
    pub theme: Theme,
    /// How long a sent message waits in the outbox so it can be undone.
    #[serde(default = "default_send_delay")]
    pub send_delay_seconds: u32,
    /// `[app.google]`: your own Google OAuth client, for Gmail accounts.
    pub google: Option<GoogleApp>,
}

/// `[app.google]`.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GoogleApp {
    /// The client JSON downloaded from Google Cloud for a Desktop app client.
    /// Defaults to `google-client.json` in the data directory.
    pub client_file: Option<String>,
}

impl Default for App {
    fn default() -> Self {
        Self {
            client_id: None,
            theme: Theme::default(),
            send_delay_seconds: default_send_delay(),
            google: None,
        }
    }
}

fn default_send_delay() -> u32 {
    10
}

/// The longest undo-send delay accepted.
pub const MAX_SEND_DELAY_SECONDS: u32 = 120;

/// Colour theme.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    /// Follow the operating system.
    #[default]
    System,
    /// Light.
    Light,
    /// Dark.
    Dark,
}

/// Which service an account's mail is at.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    /// Microsoft: Outlook.com, Hotmail and Microsoft 365, through Microsoft Graph.
    #[default]
    Graph,
    /// Gmail, through the Gmail API.
    Gmail,
}

/// `[accounts.<name>]`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Account {
    /// The mailbox address.
    pub email: String,
    /// `graph` (the default) or `gmail`.
    #[serde(default)]
    pub provider: Provider,
    /// Where to sign in: `consumers` for Outlook.com and Hotmail, otherwise
    /// the organisation's tenant ID or domain. Empty (left out) for Gmail.
    #[serde(default)]
    pub tenant: String,
    /// The name shown on sent mail. Defaults to the name on the account.
    pub display_name: Option<String>,
    /// Other addresses this mailbox can send from (Outlook.com aliases, or
    /// addresses the organisation lets it send as), offered as From choices.
    #[serde(default)]
    pub aliases: Vec<String>,
    /// The folder "processed" messages go to (`fam mail process`, the tick in
    /// the desktop app). Off when unset; created at the top level when missing.
    pub processed_folder: Option<String>,
    /// Offer "Check for spam or scam" on this account's mail (`fam mail
    /// check-spam`), which asks the `[ai]` tool. Off by default.
    #[serde(default)]
    pub spam_check: bool,
    /// Check new Inbox and Junk mail in the background (famd), as well as
    /// on request. Implies `spam_check`. Off by default.
    #[serde(default)]
    pub spam_auto: bool,
    /// Signatures for this account.
    pub signature: Option<Signature>,
}

impl Account {
    /// Whether `address` is this account's own address or one of its aliases.
    pub fn sends_as(&self, address: &str) -> bool {
        self.email.eq_ignore_ascii_case(address)
            || self.aliases.iter().any(|a| a.eq_ignore_ascii_case(address))
    }
}

/// `[accounts.<name>.signature]`, as HTML.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Signature {
    /// Added to new messages.
    pub new: Option<String>,
    /// Added to replies and forwards.
    pub reply: Option<String>,
}

/// `[calendar]`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Calendar {
    /// How far back events are kept on this device, for example `3m`.
    #[serde(default = "default_calendar_past")]
    pub past: String,
    /// How far ahead events are kept on this device, for example `1y`.
    #[serde(default = "default_calendar_future")]
    pub future: String,
    /// Named purposes (`--purpose family`) mapped to a calendar on an account.
    #[serde(default)]
    pub purposes: BTreeMap<String, Purpose>,
}

impl Default for Calendar {
    fn default() -> Self {
        Self {
            past: default_calendar_past(),
            future: default_calendar_future(),
            purposes: BTreeMap::new(),
        }
    }
}

fn default_calendar_past() -> String {
    "3m".into()
}
fn default_calendar_future() -> String {
    "1y".into()
}

/// One entry in `[calendar.purposes]`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Purpose {
    /// Account name from `[accounts]`.
    pub account: String,
    /// The calendar's display name on that account.
    pub calendar: String,
}

/// `[sync]`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sync {
    /// How far back full message bodies are kept, for example `1y`, `6m`, `90d`.
    #[serde(default = "default_window")]
    pub window: String,
    /// How far back headers are kept: `all` or a period like `window`.
    #[serde(default = "default_headers")]
    pub headers: String,
    /// What happens to bodies older than the window.
    #[serde(default)]
    pub older_bodies: OlderBodies,
    /// The most disk the body cache may use, for example `2GB` or `500MB`.
    #[serde(default = "default_cache_limit")]
    pub cache_limit: String,
    /// When attachments are downloaded.
    #[serde(default)]
    pub attachments: Attachments,
}

impl Default for Sync {
    fn default() -> Self {
        Self {
            window: default_window(),
            headers: default_headers(),
            older_bodies: OlderBodies::default(),
            cache_limit: default_cache_limit(),
            attachments: Attachments::default(),
        }
    }
}

fn default_window() -> String {
    "1y".into()
}
fn default_headers() -> String {
    "all".into()
}
fn default_cache_limit() -> String {
    "2GB".into()
}

/// `sync.older_bodies`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OlderBodies {
    /// Fetched when opened, and searched on the server.
    #[default]
    OnDemand,
    /// Never fetched; headers only.
    None,
}

/// `sync.attachments`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Attachments {
    /// Downloaded when opened or saved.
    #[default]
    OnDemand,
    /// Downloaded for every message inside the sync window.
    Window,
}

/// One `[[views]]` entry.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct View {
    /// The name shown in the folder list.
    pub name: String,
    /// The search query, in `fam mail search` syntax.
    pub query: String,
}

/// One `[[rules]]` entry. Conditions and actions are checked by the rules engine (WP 4.x).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    /// Unique per account.
    pub name: String,
    /// Account name from `[accounts]`.
    pub account: String,
    /// Where the rule runs.
    #[serde(default)]
    pub run: RuleRun,
    /// Off rules are kept but not applied.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Conditions.
    pub when: toml::Table,
    /// Actions.
    pub then: toml::Table,
}

fn default_true() -> bool {
    true
}

/// `rules.run`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleRun {
    /// A server rule on the Inbox; runs while Familiar is closed.
    #[default]
    Server,
    /// Runs in Familiar, only while the app or daemon is running.
    Local,
}

/// One `[[hooks]]` entry: a command famd runs when an event happens.
///
/// The command line goes to the system shell (`sh -c`, or `cmd /C` on
/// Windows). The event is passed as one line of JSON on stdin and in
/// `FAMILIAR_*` environment variables, never pasted into the command line.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Hook {
    /// A name for log lines. Defaults to `hooks[<n>]`.
    pub name: Option<String>,
    /// The event: `new_mail`.
    pub on: String,
    /// Only messages this search matches (`fam mail search` syntax), for
    /// example `from:club`. Default: every new message.
    #[serde(default, rename = "match")]
    pub matches: Option<String>,
    /// The command line to run.
    pub run: String,
    /// Off hooks are kept but not run.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// How long the command may run before it is stopped.
    #[serde(default = "default_hook_timeout")]
    pub timeout_seconds: u32,
}

fn default_hook_timeout() -> u32 {
    60
}

/// The events a hook can be for.
pub const HOOK_EVENTS: &[&str] = &["new_mail"];

/// `[ai]`: an AI command-line tool the user already has (`claude`,
/// `codex`) that `fam cal propose` asks for the events in an email. Off
/// until `enabled = true`, because the email is sent to the tool's maker.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ai {
    /// Send emails to the tool when asked to find events in them.
    #[serde(default)]
    pub enabled: bool,
    /// `auto` (Claude, else Codex, from PATH), `claude`, `codex`, `none`, or
    /// a path to either program.
    #[serde(default = "default_ai_tool")]
    pub tool: String,
    /// Passed to the tool as `--model`, when set.
    #[serde(default)]
    pub model: Option<String>,
    /// How long to wait for an answer.
    #[serde(default = "default_ai_timeout")]
    pub timeout_seconds: u32,
    /// Only these accounts' mail is sent. Default: every account.
    #[serde(default)]
    pub accounts: Option<Vec<String>>,
}

impl Default for Ai {
    fn default() -> Self {
        Self {
            enabled: false,
            tool: default_ai_tool(),
            model: None,
            timeout_seconds: default_ai_timeout(),
            accounts: None,
        }
    }
}

fn default_ai_tool() -> String {
    "auto".into()
}

fn default_ai_timeout() -> u32 {
    90
}

/// The `[ai] tool` names (anything else is a path).
pub const AI_TOOLS: &[&str] = &["auto", "claude", "codex", "none"];

/// `[agent]`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Agent {
    /// Access levels agent sessions get on every account. `send`, `delete`
    /// and `rules` can't go here: they are granted per account.
    #[serde(default = "default_agent_allow")]
    pub allow: Vec<String>,
    /// More access on one account, keyed by account name
    /// (`[agent.accounts.hotmail] allow = ["send"]`).
    #[serde(default)]
    pub accounts: BTreeMap<String, AgentGrant>,
}

impl Default for Agent {
    fn default() -> Self {
        Self {
            allow: default_agent_allow(),
            accounts: BTreeMap::new(),
        }
    }
}

/// `[agent.accounts.<name>]`.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AgentGrant {
    /// Access levels added on this account.
    #[serde(default)]
    pub allow: Vec<String>,
}

fn default_agent_allow() -> Vec<String> {
    vec!["read".into(), "draft".into()]
}

/// The values `agent.allow` accepts. These match `familiar_core::Access`
/// (a test in familiar-core keeps the two in step).
pub const AGENT_ACCESS: &[&str] = &["read", "draft", "write", "send", "delete", "rules"];

/// The access levels that need a grant per account: sending (and so
/// forwarding), deleting and rule changes.
pub const PER_ACCOUNT_ACCESS: &[&str] = &["send", "delete", "rules"];
