import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { run } from "../api";
import { onStoreChanged } from "../list/api";
import { notify } from "../state";
import type { ThreadMessage } from "../../../../../bindings/commands";
import { errorText, openReader } from "./api";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

function ConversationBody(props: { message: ThreadMessage }) {
  const [body, { refetch }] = createResource(() => props.message.id, async message => {
    const mail = await run("mail.fetch", { message, format: "text" });
    if (!mail.is_read) {
      void run("mail.read", { messages: [message] }).catch(e => notify(errorText(e), true));
    }
    return mail.body;
  });
  return <div class="conversation-body">
    <Show when={!body.error} fallback={<p role="alert">{errorText(body.error)} <button onClick={() => void refetch()}>Retry</button></p>}>
      <div class="conversation-text">{body.loading ? "Loading message…" : body() || "(No message text)"}</div>
    </Show>
    <button onClick={() => openReader(props.message)}>Open message in its own window</button>
  </div>;
}

/** The folder selection stays on the original message while reading its replies. */
export function Conversation(props: { message: number }) {
  const [thread, { refetch }] = createResource(() => props.message, async message => {
    const result = await run("mail.thread", { message });
    const current = (m: ThreadMessage) => m.id === message || m.copies.includes(message);
    return { message, messages: result.messages.filter(m => !m.in_trash || current(m)), current };
  });
  const stop = onStoreChanged(() => void refetch());
  onCleanup(() => void stop.then(unlisten => unlisten()));
  const [all, setAll] = createSignal(false);
  const [expanded, setExpanded] = createSignal<number | null>(null);
  const conversation = () => {
    const value = !thread.error && thread();
    return value && value.message === props.message && value.messages.length > 1 ? value : null;
  };

  return <Show when={conversation()}>{data => {
    const messages = () => data().messages;
    const visible = () => all() ? messages() : messages().slice(-3);
    return <section class="conversation" aria-label="Conversation">
      <header>
        <strong>Conversation</strong>
        <span>{messages().length} messages</span>
        <Show when={messages().length > 3}>
          <button aria-expanded={all()} onClick={() => setAll(!all())}>
            {all() ? "Hide earlier messages" : `Show ${messages().length - 3} earlier`}
          </button>
        </Show>
      </header>
      <ol>
        <For each={visible().map(m => m.id)}>{(id, index) => {
          const m = () => visible()[index()]!;
          const current = () => data().current(m());
          const open = () => expanded() === id;
          const summary = () => <>
            <strong>{m().from_me ? "You" : m().from.name || m().from.addr}</strong>
            <span class="conversation-folder">{current() ? "Open · " : ""}{m().folder}</span>
            <time dateTime={m().received_at}>{dateFormat.format(new Date(m().received_at))}</time>
            <Show when={!open()}><span class="conversation-preview">{m().preview}</span></Show>
          </>;
          return <li>
            <Show when={!current()} fallback={<div class="conversation-row" aria-current="true">{summary()}</div>}>
              <button class="conversation-row" aria-expanded={open()} onClick={() => setExpanded(open() ? null : id)}>
                {summary()}
              </button>
              <Show when={open()}><ConversationBody message={m()} /></Show>
            </Show>
          </li>;
        }}</For>
      </ol>
    </section>;
  }}</Show>;
}
