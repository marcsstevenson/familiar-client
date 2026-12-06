// The reading pane (WP 3.3): opens whatever message `selectedMessage()` names.
//
// The header shows straight from the store; when the body isn't on this
// device the pane asks again without `local`, which downloads it through
// famd. Bodies arrive sanitised from Rust (crates/gui/src/reading) and are
// shown in a frame where nothing can run. Remote images stay blocked unless
// allowed for this message or always for the sender. Opening a message
// marks it read.
import { For, Show, createEffect, createResource, createSignal, on, onCleanup } from "solid-js";
import { onStoreChanged } from "../list/api";
import { dateWords } from "../calendar/proposals";
import { run } from "../api";
import { keyFor } from "../actions/registry";
import { openCompose } from "../compose/spec";
import { type SpamResult, multiPicked, selectedMessage, setReadingFrom, setSpamDialog, spamDialog, spamSettings } from "../state";
import { gradeLevel, gradeWords } from "../spam/SpamDialog";
import { resolvedTheme } from "../theme";
import { Attachments } from "./Attachments";
import { CopyButton } from "./CopyButton";
import { Conversation } from "./Conversation";
import { type MailFetchOutput, type ReadView, type SpamStatus, spamStatus, errorText, openLink, openMessage, trustSender } from "./api";
import { mismatch } from "./links";
import { type HoverLink, MessageFrame } from "./MessageFrame";
import { PickedSummary } from "./PickedSummary";
import { ReplyBar } from "./ReplyBar";
import "./reading.css";

type Addr = MailFetchOutput["from"];

const who = (a: Addr) => (a.name ? `${a.name} <${a.addr}>` : a.addr);

function when(rfc3339: string): string {
  const d = new Date(rfc3339);
  return Number.isNaN(d.getTime())
    ? rfc3339
    : d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
}

export function ReadingPane(props: { standalone?: boolean }) {
  const [view, setView] = createSignal<ReadView | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [hover, setHover] = createSignal<HoverLink>(null);
  const [status, setStatus] = createSignal<string | null>(null);
  const [links, { refetch: refreshLinks }] = createResource(selectedMessage, async message => ({
    message, events: await run("mail.events", { message }),
  }));
  const stopLinks = onStoreChanged(() => { if (selectedMessage() !== null) void refreshLinks(); });
  onCleanup(() => void stopLinks.then(stop => stop()));
  // In the dark theme, messages show dark unless switched to light, one at a time.
  const [light, setLight] = createSignal(false);
  const dark = () => resolvedTheme() === "dark" && !light();
  let pane!: HTMLElement;
  // Answers for a message no longer selected are dropped.
  let generation = 0;
  let openedAt = 0;

  const load = async (id: number, showImages: boolean) => {
    const g = ++generation;
    setError(null);
    setStatus(null);
    try {
      let v = await openMessage(id, true, showImages);
      if (g !== generation) return;
      setView(v);
      setReadingFrom(v.message.from.addr);
      // Opening a message reads it, as in Outlook.
      if (!v.message.is_read) {
        run("mail.read", { messages: [id] }).catch((e) =>
          setStatus(`Couldn't mark it read: ${errorText(e)}`),
        );
      }
      if (v.html === null || v.inline_pending) {
        setLoading(true);
        v = await openMessage(id, false, showImages);
        if (g !== generation) return;
        setView(v);
      }
    } catch (e) {
      if (g === generation) setError(errorText(e));
    } finally {
      if (g === generation) setLoading(false);
    }
  };

  createEffect(
    on(selectedMessage, (id) => {
      setView(null);
      setHover(null);
      setLight(false);
      setReadingFrom("");
      if (id === null) {
        generation++;
        return;
      }
      openedAt = performance.now();
      void load(id, false);
    }),
  );

  // Returning from the compose window should show the saved subject and body.
  const refreshDraft = () => {
    const m = view()?.message;
    if (m?.is_draft && m.id === selectedMessage()) void load(m.id, false);
  };
  window.addEventListener("focus", refreshDraft);
  onCleanup(() => window.removeEventListener("focus", refreshDraft));

  const showImages = () => {
    const id = selectedMessage();
    if (id !== null) void load(id, true);
  };

  const setTrusted = async (addr: string, trusted: boolean) => {
    try {
      await trustSender(addr, trusted);
      const id = selectedMessage();
      if (id !== null) void load(id, false);
    } catch (e) {
      setStatus(`Couldn't save: ${errorText(e)}`);
    }
  };

  const open = (href: string) => {
    openLink(href).catch((e) => setStatus(`Couldn't open the link: ${errorText(e)}`));
  };

  const [headerActive, setHeaderActive] = createSignal(false);
  const [check, setCheck] = createSignal<SpamStatus | { state: "unavailable"; reason: string }>();
  const [reloadCheck, setReloadCheck] = createSignal(0);
  // Refresh on open, hover, keyboard focus and closing the check dialog.
  // While the header is visible, follow attempts made in any window or by famd.
  const checkId = () => {
    const m = view()?.message;
    return m && spamSettings.accounts.includes(m.account) ? m.id : null;
  };
  createEffect(on(checkId, () => setCheck(undefined)));
  createEffect(() => {
    reloadCheck();
    const id = checkId();
    const visible = headerActive();
    const dialog = spamDialog();
    if (id === null || dialog) return;
    let active = true;
    let timer: number;
    const refresh = async () => {
      try {
        const latest = await spamStatus(id);
        if (!active) return;
        setCheck(latest);
        if (visible || latest.state === "running" || latest.state === "pending") {
          timer = window.setTimeout(refresh, visible || latest.state === "running" ? 3000 : 15000);
        }
      } catch (e) {
        if (active) setCheck({ state: "unavailable", reason: errorText(e) });
      }
    };
    void refresh();
    onCleanup(() => { active = false; window.clearTimeout(timer); });
  });
  const spam = () => {
    const latest = check();
    return latest?.state === "checked" ? latest.result : latest && "previous" in latest ? latest.previous : null;
  };
  const checkLabel = () => {
    const latest = check();
    switch (latest?.state) {
      case "unavailable": return `Couldn’t read scam check status. ${latest.reason}`;
      case "failed": return `Scam check needs a retry. ${latest.reason}`;
      case "pending": return "Awaiting automatic scam check";
      case "running": return "Checking for spam or scam…";
      case "unchecked": return "Scam check hasn’t run";
      default: return "Loading scam check status…";
    }
  };
  // The result stands out only when it disagrees with where the message is:
  // 50% or more outside Junk, or under 50% in Junk. Otherwise it shows only
  // while the pointer is over the header.
  const spamStandsOut = (r: SpamResult) => {
    if (!r.ai) return false;
    return Math.max(r.ai.spam, r.ai.scam) >= 50 !== (r.folder === "junkemail");
  };

  const loaded = () => {
    pane.dataset.openMs = (performance.now() - openedAt).toFixed(1);
  };

  return (
    <section class="pane reading" aria-label="Reading pane" ref={pane}>
      <Show
        when={view()}
        fallback={
          <div class="pane-empty">
            <Show when={!error() && selectedMessage() === null} fallback={error() ?? ""}>
              <Show when={multiPicked()} fallback={<div class="pane-empty-stack">
                <span class="reading-empty-kea" aria-hidden="true" />
                <p class="pane-hint">
                  Select a message. <kbd>{keyFor("next") ?? "j"}</kbd> and <kbd>{keyFor("previous") ?? "k"}</kbd> move
                  through the list, <kbd>{keyFor("palette") ?? "Ctrl+K"}</kbd> does everything else.
                </p>
              </div>}>
                <PickedSummary />
              </Show>
            </Show>
          </div>
        }
      >
        {(v) => {
          const m = () => v().message;
          return (
            <div class="reading-message">
              <header class="reading-header"
                onPointerEnter={() => setHeaderActive(true)}
                onPointerLeave={e => setHeaderActive(e.currentTarget.contains(document.activeElement))}
                onFocusIn={() => setHeaderActive(true)}
                onFocusOut={e => setHeaderActive(e.currentTarget.matches(":hover") || e.currentTarget.contains(e.relatedTarget as Node | null))}>
                <div class="reading-title">
                  <h1 class="reading-subject reading-copyable">
                    {m().subject || "(no subject)"}
                    <Show when={m().subject}>
                      <CopyButton text={() => m().subject} label="Copy subject" />
                    </Show>
                  </h1>
                  <ReplyBar message={m()} standalone={props.standalone} />
                  <Show when={resolvedTheme() === "dark" && v().html}>
                    <button
                      class="reading-mode"
                      aria-pressed={light()}
                      title={light() ? "Show this message dark" : "Show this message light"}
                      aria-label={light() ? "Show this message dark" : "Show this message light"}
                      onClick={() => setLight(!light())}
                    >
                      {light() ? "☾" : "☀"}
                    </button>
                  </Show>
                </div>
                <div class="reading-from reading-copyable">
                  {who(m().from)}
                  <Show when={m().from.addr}>
                    <CopyButton text={() => m().from.addr} label="Copy sender address" />
                  </Show>
                </div>
                <div class="reading-meta">
                  <Show when={m().to.length > 0}>
                    <span class="reading-copyable">
                      To: <For each={m().to}>{(a, i) => <>{i() > 0 ? ", " : ""}{who(a)}</>}</For>
                      <CopyButton
                        text={() => m().to.map((a) => a.addr).join(", ")}
                        label={m().to.length > 1 ? "Copy recipient addresses" : "Copy recipient address"}
                      />
                    </span>
                  </Show>
                  <Show when={m().cc.length > 0}>
                    <span>
                      Cc: <For each={m().cc}>{(a, i) => <>{i() > 0 ? ", " : ""}{who(a)}</>}</For>
                    </span>
                  </Show>
                  <span class="muted">{when(m().received_at)}</span>
                  <span class="muted">{m().account} / {m().folder}</span>
                </div>
                <Show when={!links.error && links()?.message === m().id && links()?.events.length}>
                  <div class="reading-events"><span>Calendar</span><For each={links()?.events}>{event =>
                    <button onClick={() => void run("ui.event", { event: event.id }).catch(err => setStatus(errorText(err)))}>
                      {event.subject || "(No subject)"} · {dateWords(event.start.slice(0, 10))}{event.start.length > 10 && " · " + event.start.slice(11, 16)}
                    </button>}</For></div>
                </Show>
                {/* Shown only while the pointer is over the header (or it has
                    focus), so it takes no room otherwise. */}
                <Show when={spam() && !spamStandsOut(spam()!) ? spam() : null}>
                  {(r) => (
                    <div class="reading-trusted" role="note">
                      <span class={`reading-spam spam-${gradeLevel(r())}`}>Checked: {gradeWords(r())}</span>
                      <button onClick={() => setSpamDialog({ message: m().id, saved: r() })}>Details</button>
                    </div>
                  )}
                </Show>
                <Show when={checkId() !== null && check()?.state !== "checked"}>
                  <div class="reading-trusted" role="note">
                    <span>{checkLabel()}</span>
                    <Show when={check() && check()?.state !== "running"}>
                      <button onClick={() => check()?.state === "unavailable" ? setReloadCheck(n => n + 1) : setSpamDialog({ message: m().id })}>
                        {check()?.state === "unavailable" ? "Refresh status" : check()?.state === "failed" ? "Retry" : "Check now"}
                      </button>
                    </Show>
                  </div>
                </Show>
                <Show when={v().sender_trusted}>
                  <div class="reading-trusted" role="note">
                    <span>Images from {m().from.addr} are always shown.</span>
                    <button onClick={() => setTrusted(m().from.addr, false)}>Stop</button>
                  </div>
                </Show>
              </header>
              <Show when={v().blocked_images > 0 && !v().images_shown}>
                <div class="reading-banner" role="note">
                  <span>
                    {v().blocked_images === 1
                      ? "1 remote image was blocked to protect your privacy."
                      : `${v().blocked_images} remote images were blocked to protect your privacy.`}
                  </span>
                  <button onClick={showImages}>Show images</button>
                  <Show when={m().from.addr}>
                    <button onClick={() => setTrusted(m().from.addr, true)}>
                      Always show from {m().from.addr}
                    </button>
                  </Show>
                </div>
              </Show>
              <Show when={spam() && spamStandsOut(spam()!) ? spam() : null}>
                {(r) => (
                  <div class="reading-banner" role="note">
                    <span class={`reading-spam spam-${gradeLevel(r())}`}>Checked: {gradeWords(r())}</span>
                    <button onClick={() => setSpamDialog({ message: m().id, saved: r() })}>Details</button>
                  </div>
                )}
              </Show>
              <Show when={m().has_attachments}>
                <Attachments message={m().id} onStatus={setStatus} />
              </Show>
              <Show when={error()}>
                <div class="reading-banner warn" role="alert">{error()}</div>
              </Show>
              <Show
                when={v().html}
                fallback={
                  <div class="reading-wait">{loading() ? "Downloading the message…" : "The body isn't on this device."}</div>
                }
              >
                {(html) => <MessageFrame message={m().id} standalone={props.standalone} html={html()} dark={dark()} onHover={setHover} onOpen={open} onLoad={loaded}
                  onQuote={(index, action) => openCompose({ kind: "quoted", message: m().id, index, action })
                    .catch((e) => setStatus(`Couldn't open the draft: ${errorText(e)}`))} />}
              </Show>
              <Conversation message={m().id} />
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
            </div>
          );
        }}
      </Show>
    </section>
  );
}
