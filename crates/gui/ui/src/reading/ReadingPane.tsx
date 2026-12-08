// The reading pane (WP 3.3): opens whatever message `selectedMessage()` names.
//
// A message on its own fills the pane. A message in a conversation shows the
// whole conversation as a stack of cards, oldest first, as Outlook does: each
// card has its own sender, recipients, date and reply actions, and the
// earlier messages quoted under a reply are hidden behind "…". Messages in
// other folders (your own replies in Sent Items) are part of the stack.
//
// A draft selected in the list opens for editing, as Outlook does, unless a
// compose window already has it open.
import { For, Show, createEffect, createResource, createSignal, on, onCleanup, onMount } from "solid-js";
import { run } from "../api";
import { keyFor } from "../actions/registry";
import { InlineComposer } from "../compose/ComposeWindow";
import { draftInWindow } from "../compose/recovery";
import { openCompose, poppedDrafts, setPoppedDrafts } from "../compose/spec";
import { onStoreChanged } from "../list/api";
import { multiPicked, selectedMessage, selectedRow, setReadingFrom } from "../state";
import type { ThreadMessage } from "../../../../../bindings/commands";
import { CopyButton } from "./CopyButton";
import { errorText } from "./api";
import { mismatch } from "./links";
import { MessageCard } from "./MessageCard";
import type { HoverLink } from "./MessageFrame";
import { PickedSummary } from "./PickedSummary";
import { replyIcon } from "./replyIcon";
import "./reading.css";

/** Conversations up to this long open every message; longer ones open the
 * selected, newest and unread messages and fold the rest to one line each. */
const OPEN_ALL = 5;

const shortWhen = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function ReadingPane(props: { standalone?: boolean }) {
  const [hover, setHover] = createSignal<HoverLink>(null);
  const [status, setStatus] = createSignal<string | null>(null);
  const [thread, { refetch }] = createResource(selectedMessage, async message => {
    const result = await run("mail.thread", { message });
    const current = (m: ThreadMessage) => m.id === message || m.copies.includes(message);
    // Deleted and junk messages stay out, unless that is the one opened.
    return { message, messages: result.messages.filter(m => !m.in_trash || current(m)), current };
  });
  // The selected draft, if the list says it is one (not in a reader window).
  const draft = () => {
    const id = selectedMessage();
    const row = selectedRow();
    return !props.standalone && id !== null && row?.id === id && row.is_draft ? id : null;
  };
  const [windowed, { refetch: recheck }] = createResource(draft, async id => ({ id, open: await draftInWindow(id).catch(() => false) }));
  // Back from a compose window: it may have closed.
  const focused = () => {
    if (poppedDrafts().size) setPoppedDrafts(new Set<number>());
    if (draft() !== null) void recheck();
  };
  window.addEventListener("focus", focused);
  onCleanup(() => window.removeEventListener("focus", focused));
  const known = () => {
    const id = draft();
    const w = windowed.latest;
    return id !== null && w?.id === id ? { id, open: w.open || poppedDrafts().has(id) } : null;
  };
  /** The draft to edit here. */
  const editing = () => {
    const k = known();
    return k && !k.open ? k.id : null;
  };

  const stop = onStoreChanged(() => { if (selectedMessage() !== null) void refetch(); });
  onCleanup(() => void stop.then(unlisten => unlisten()));

  /** The conversation of the selected message, once known and if it has more than one message. */
  const conversation = () => {
    const value = !thread.error && thread();
    return value && value.message === selectedMessage() && value.messages.length > 1 ? value : null;
  };
  // The selected message keeps its own ID (and so its card) when the
  // conversation arrives, even where the conversation lists another copy.
  const ids = (): number[] => {
    const selected = selectedMessage();
    if (selected === null) return [];
    const c = conversation();
    return c ? c.messages.map(m => (c.current(m) ? selected : m.id)) : [selected];
  };
  const header = (id: number) => {
    const c = conversation();
    return c?.messages.find(m => m.id === id || (id === c.message && c.current(m)));
  };
  const stacked = () => conversation() !== null;

  // Cards opened stay open: reading one marks it read, which must not fold it.
  const [opened, setOpened] = createSignal<ReadonlySet<number>>(new Set());
  createEffect(on(selectedMessage, () => {
    setOpened(new Set<number>());
    setHover(null);
    setStatus(null);
    setReadingFrom("");
  }));
  createEffect(() => {
    const c = conversation();
    if (!c) return;
    const all = c.messages.length <= OPEN_ALL;
    const last = c.messages[c.messages.length - 1];
    const add = c.messages.filter(m => all || m === last || !m.is_read).map(m => m.id);
    setOpened(was => (add.every(id => was.has(id)) ? was : new Set([...was, ...add])));
  });
  // The selected message comes first: the other cards wait, folded, until it
  // shows and the selection has rested a moment, so moving down the list
  // with the keys loads one message per stop, not a conversation.
  const [others, setOthers] = createSignal(false);
  let rest: number | undefined;
  createEffect(on(selectedMessage, () => {
    window.clearTimeout(rest);
    setOthers(false);
  }));
  onCleanup(() => window.clearTimeout(rest));
  const isOpen = (id: number) => id === selectedMessage() || (others() && opened().has(id));

  let pane!: HTMLElement;
  let scroller: HTMLDivElement | undefined;
  let stack: HTMLDivElement | undefined;
  let openedAt = 0;
  // The selected card stays at the top while the cards above it load and
  // grow, until they have all settled or the reader scrolls.
  let pinned = false;
  let waiting = new Set<number>();
  let seen = new Set<number>();
  let release: number | undefined;
  createEffect(on(selectedMessage, () => {
    openedAt = performance.now();
    pinned = true;
    waiting = new Set();
    seen = new Set();
    window.clearTimeout(release);
    release = window.setTimeout(() => { pinned = false; }, 4000);
  }));
  onCleanup(() => window.clearTimeout(release));
  const pin = () => {
    if (!pinned || !scroller || !stacked()) return;
    const card = scroller.querySelector<HTMLElement>("[data-primary]");
    if (card) scroller.scrollTop = card.offsetTop - 8;
  };
  createEffect(() => {
    // Cards still to settle: the open ones.
    for (const id of ids()) {
      if (isOpen(id) && !seen.has(id)) {
        seen.add(id);
        waiting.add(id);
      }
    }
    queueMicrotask(pin);
  });
  const settled = (id: number, shown: boolean) => {
    if (id === selectedMessage() && shown) pane.dataset.openMs = (performance.now() - openedAt).toFixed(1);
    waiting.delete(id);
    pin();
    if (id === selectedMessage() && !others()) {
      window.clearTimeout(rest);
      rest = window.setTimeout(() => setOthers(true), 150);
    }
    if (waiting.size === 0 && pinned && others()) {
      window.clearTimeout(release);
      release = window.setTimeout(() => { pinned = false; }, 400);
    }
  };
  onMount(() => {
    const resized = new ResizeObserver(pin);
    createEffect(() => {
      resized.disconnect();
      if (stacked() && stack) resized.observe(stack);
    });
    onCleanup(() => resized.disconnect());
  });

  const subject = () => conversation()?.messages[0]?.subject ?? "";
  const newest = () => ids()[ids().length - 1];
  const reply = (spec: Parameters<typeof openCompose>[0]) =>
    void openCompose(spec).catch(e => setStatus(`Couldn't open the draft: ${errorText(e)}`));

  return (
    <section class="pane reading" aria-label="Reading pane" ref={pane}>
      <Show
        when={selectedMessage() !== null}
        fallback={
          <div class="pane-empty">
            <Show when={multiPicked()} fallback={<div class="pane-empty-stack">
              <span class="reading-empty-kea" aria-hidden="true" />
              <p class="pane-hint">
                Select a message. <kbd>{keyFor("next") ?? "j"}</kbd> and <kbd>{keyFor("previous") ?? "k"}</kbd> move
                through the list, <kbd>{keyFor("palette") ?? "Ctrl+K"}</kbd> does everything else.
              </p>
            </div>}>
              <PickedSummary />
            </Show>
          </div>
        }
      >
        <Show when={editing()} keyed fallback={<Show when={draft() === null || known()}>
        <div class="reading-thread" classList={{ stacked: stacked() }} ref={scroller}
          onWheel={() => { pinned = false; }} onPointerDown={() => { pinned = false; }} onKeyDown={() => { pinned = false; }}>
          <div class="reading-stack" ref={stack}>
            <Show when={known()?.open}>
              <p class="reading-note" role="note">This draft is open in a window of its own.</p>
            </Show>
            <Show when={stacked()}>
              <h1 class="reading-subject reading-copyable">
                {subject() || "(no subject)"}
                <Show when={subject()}>
                  <CopyButton text={subject} label="Copy subject" />
                </Show>
                <span class="reading-count">{ids().length} messages</span>
              </h1>
            </Show>
            <For each={ids()}>{id => (
              <Show
                when={isOpen(id)}
                fallback={<Show when={header(id)}>{m => (
                  <button class="reading-folded" title="Show this message"
                    onClick={() => { pinned = false; setOthers(true); setOpened(was => new Set([...was, id])); }}>
                    <strong>{m().from_me ? "You" : m().from.name || m().from.addr}</strong>
                    <span class="reading-folded-preview">{m().preview}</span>
                    <time dateTime={m().received_at}>{shortWhen.format(new Date(m().received_at))}</time>
                  </button>
                )}</Show>}
              >
                <div class="reading-card" data-primary={id === selectedMessage() ? "" : undefined}>
                  <MessageCard
                    id={id}
                    standalone={props.standalone}
                    stacked={stacked()}
                    primary={id === selectedMessage()}
                    showSubject={!stacked()}
                    collapseQuoted={stacked() && id !== ids()[0] && !/^\s*(fwd?|tr|wg)\s*:/i.test(header(id)?.subject ?? "")}
                    onHover={setHover}
                    onStatus={setStatus}
                    onSettled={shown => settled(id, shown)}
                  />
                </div>
              </Show>
            )}</For>
            <Show when={stacked() && newest()}>{id => (
              <div class="reading-reply" role="group" aria-label="Answer the newest message">
                <button onClick={() => reply({ kind: "reply", message: id() })}>{replyIcon("reply")} Reply</button>
                <button onClick={() => reply({ kind: "reply", message: id(), all: true })}>{replyIcon("replyAll")} Reply all</button>
                <button onClick={() => reply({ kind: "forward", message: id() })}>{replyIcon("forward")} Forward</button>
              </div>
            )}</Show>
          </div>
        </div>
        </Show>}>
          {id => <InlineComposer draft={id} />}
        </Show>
        <Show when={hover() ?? status()}>
          <div class="reading-status" role="status">
            <Show when={hover()} fallback={status()}>
              {(h) => {
                const claimed = () => mismatch(h().href, h().text);
                return (
                  <>
                    <Show when={claimed()}>
                      <strong class="warn">Not {claimed()}: </strong>
                    </Show>
                    {h().href}
                  </>
                );
              }}
            </Show>
          </div>
        </Show>
      </Show>
    </section>
  );
}
