// The Get started checklist's state (onboarding WP OB.6). Item ticks come from
// config.toml (crates/gui/src/get_started.rs), so a hand edit ticks them too;
// what the config can't say (dismissed, ticked by hand, tips shown) is kept in
// onboarding.json in the data folder.
import { invoke } from "@tauri-apps/api/core";
import { createSignal } from "solid-js";
import { keyFor } from "../actions/registry";

export type AccountFacts = {
  name: string;
  email: string;
  provider: "microsoft" | "gmail";
  signature_new: string | null;
  signature_reply: string | null;
  aliases: string[];
  processed_folder: string | null;
  spam_check: boolean;
};

export type Facts = { accounts: AccountFacts[]; hooks: boolean; agent_section: boolean; ai_tool: boolean };

type UiState = {
  /** The folder pane's Get started entry was hidden. */
  dismissed?: boolean;
  /** Items ticked by hand (or skipped). */
  ticked?: string[];
  tips_off?: boolean;
  /** How many times each tip has shown. */
  tips?: Record<string, number>;
  sheet_opened?: boolean;
  palette_used?: boolean;
};

const [ui, setUi] = createSignal<UiState>({});
let loaded = false;
export const onboardingUi = ui;

export async function loadOnboardingUi(): Promise<void> {
  try {
    setUi(await invoke<UiState>("onboarding_ui_state"));
    loaded = true;
  } catch {
    // No data folder: the checklist still works, it just isn't remembered.
  }
}

export function updateOnboardingUi(change: Partial<UiState>): void {
  const next = { ...ui(), ...change };
  setUi(next);
  if (loaded) void invoke("save_onboarding_ui_state", { state: next }).catch(() => {});
}

export function tickByHand(id: string, on = true): void {
  const ticked = new Set(ui().ticked ?? []);
  if (on) ticked.add(id);
  else ticked.delete(id);
  updateOnboardingUi({ ticked: [...ticked] });
}

const [facts, setFacts] = createSignal<Facts | null>(null);
export { facts };
export async function refreshFacts(): Promise<void> {
  try {
    setFacts(await invoke<Facts>("get_started_facts"));
  } catch {
    // An invalid config: the status bar already says so.
  }
}

/** Changes one account setting in config.toml, then rereads the facts. */
export async function setAccountSetting(account: string, key: string, value: unknown): Promise<void> {
  await invoke("set_account_setting", { account, key, value });
  await refreshFacts();
}

export type ItemId = "keys" | "signature" | "aliases" | "processed" | "spam" | "agents" | "hooks" | "backup";
export type Item = { id: ItemId; title: string; done: boolean };

export function items(): Item[] {
  const f = facts();
  const s = ui();
  const hand = new Set(s.ticked ?? []);
  const accounts = f?.accounts ?? [];
  const list: Item[] = [
    { id: "keys", title: "Learn the keys", done: !!s.sheet_opened && !!s.palette_used },
    { id: "signature", title: "Add your signature", done: accounts.length > 0 && accounts.every((a) => !!a.signature_new) },
    { id: "aliases", title: "Add the addresses you send from", done: hand.has("aliases") || accounts.some((a) => a.aliases.length > 0) },
    { id: "processed", title: "Set up a Processed folder", done: accounts.some((a) => !!a.processed_folder) },
    { id: "spam", title: "Check mail for spam and scams", done: accounts.some((a) => a.spam_check) },
    { id: "agents", title: "Let AI agents use your mail", done: hand.has("agents") || !!f?.agent_section },
    { id: "hooks", title: "Run a command on new mail", done: !!f?.hooks },
    { id: "backup", title: "Back up your config", done: hand.has("backup") },
  ];
  // The spam check needs Claude Code or Codex on this computer.
  return list.filter((i) => i.id !== "spam" || f?.ai_tool || i.done);
}

export const [getStartedOpen, setGetStartedOpen] = createSignal(false);
export const [shortcutsOpen, setShortcutsOpen] = createSignal(false);

// --- One-time keyboard tips --------------------------------------------------

type TipAction = "archive" | "delete" | "reply" | "next";
const TIP_TEXT: Record<TipAction, (key: string) => string> = {
  archive: (k) => `press ${k} to archive`,
  delete: (k) => `press ${k} to delete`,
  reply: (k) => `press ${k} to reply`,
  next: (k) => `press ${k} and ${keyFor("previous") ?? "k"} to move through messages`,
};
/** Each tip shows at most this many times. */
const TIP_LIMIT = 3;

export const [tip, setTip] = createSignal<string | null>(null);
let tipTimer: ReturnType<typeof setTimeout> | undefined;

/** Someone did with the mouse what a single key does: say so, the first few times. */
export function mouseTip(action: TipAction): void {
  const s = ui();
  if (!loaded || s.tips_off) return;
  const shown = s.tips?.[action] ?? 0;
  const key = keyFor(action);
  if (shown >= TIP_LIMIT || !key) return;
  updateOnboardingUi({ tips: { ...s.tips, [action]: shown + 1 } });
  setTip(TIP_TEXT[action](key));
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => setTip(null), 8000);
}

export function stopTips(): void {
  setTip(null);
  updateOnboardingUi({ tips_off: true });
}
