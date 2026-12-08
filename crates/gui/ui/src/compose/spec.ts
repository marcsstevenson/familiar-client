// What a compose window writes, and how other panes open one. A window gets
// its spec in the URL (`#compose=<json>`), so each draft has a window of its own.
import { invoke } from "@tauri-apps/api/core";
import { createSignal } from "solid-js";
import { notify } from "../state";

export type ComposeSpec =
  /** A new message, optionally from a given account and to given people. */
  | { kind: "new"; account?: string; to?: string[] }
  /** A reply (or reply all) to a message, by local message ID. */
  | { kind: "reply"; message: number; all?: boolean }
  /** A forward of a message. */
  | { kind: "forward"; message: number }
  /** A From row inside the body of a forwarded or replied-to message. */
  | { kind: "quoted"; message: number; index: number; action: QuoteAction }
  /** An existing draft, by local message ID (made here, by `fam`, or by Outlook). */
  | { kind: "draft"; draft: number };

export type QuoteAction = "reply" | "replyAll" | "forward";

/** Opens a compose window. */
export function openCompose(spec: ComposeSpec): Promise<void> {
  return invoke("open_compose", { spec });
}

/** Saves of the draft open in the reading pane, by draft ID. */
export const inlineSavers = new Map<number, () => Promise<void>>();

/** Drafts this window has opened in windows of their own: the reading pane
 * shows them read-only rather than edit them in two places. Cleared when this
 * window has the focus again (see the reading pane). */
export const [poppedDrafts, setPoppedDrafts] = createSignal<ReadonlySet<number>>(new Set());

/** Opens a draft in a compose window, once the reading pane has saved what
 * was typed in it there. */
export async function openDraftWindow(draft: number): Promise<void> {
  await inlineSavers.get(draft)?.();
  setPoppedDrafts((s) => new Set(s).add(draft));
  try {
    await openCompose({ kind: "draft", draft });
  } catch (e) {
    // No window: edit it here again.
    setPoppedDrafts((s) => new Set([...s].filter((d) => d !== draft)));
    notify(`Couldn't open a window: ${e instanceof Error ? e.message : String(e)}`, true);
  }
}

/** The spec this window was opened with, if it is a compose window. */
export function composeSpec(): ComposeSpec | { kind: "resume"; editor: string } | null {
  const m = /^#compose=(.*)$/.exec(window.location.hash);
  if (!m?.[1]) return null;
  try {
    return JSON.parse(decodeURIComponent(m[1])) as ComposeSpec;
  } catch {
    return null;
  }
}
