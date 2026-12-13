// The Get started checklist (onboarding WP OB.6): optional set-up, each item
// ticked from config.toml and opening the thing it describes. None of it is
// required, and the folder pane's entry can be hidden.
import { ActionIcon } from "../ActionIcon";
import { invoke } from "@tauri-apps/api/core";
import { For, Match, Show, Switch, createResource, createSignal, onMount } from "solid-js";
import { keyFor } from "../actions/registry";
import { run } from "../api";
import { CopyButton } from "../reading/CopyButton";
import { notify } from "../state";
import { type AccountFacts, type Item, facts, items, onboardingUi, refreshFacts, setAccountSetting, setShortcutsOpen,
  tickByHand, updateOnboardingUi } from "./getStarted";
import { SignatureEditor } from "./SignatureEditor";
import "./get-started.css";

const MCP_LINE = "claude mcp add familiar -- fam mcp serve";

/** The folder pane's entry: "Get started, 3 of 8", until it is hidden. */
export function GetStartedLink(props: { onOpen: () => void }) {
  const done = () => items().filter((i) => i.done).length;
  return (
    <Show when={!onboardingUi().dismissed && facts()}>
      <button type="button" class="get-started-link" onClick={props.onOpen}>
        Get started <span class="get-started-count">{done()} of {items().length}</span>
      </button>
    </Show>
  );
}

export function GetStarted(props: { onClose: () => void; openPalette: () => void }) {
  const [signing, setSigning] = createSignal<AccountFacts | null>(null);
  onMount(() => void refreshFacts());
  const accounts = () => facts()?.accounts ?? [];
  // A failed write says why in the status bar; the facts show what stuck.
  const save = (account: string, key: string, value: unknown, done: string) =>
    setAccountSetting(account, key, value).then(() => notify(done), (e) => notify(String(e), true));

  const body = (item: Item) => (
    <Switch>
      <Match when={item.id === "keys"}>
        <p>Most things have a single key. Press <kbd>?</kbd> for the list, and <kbd>{keyFor("palette") ?? "Ctrl+K"}</kbd>
          {" "}for every command, which also shows the <code>fam</code> line that does the same.</p>
        <div class="get-started-actions">
          <button type="button" onClick={() => setShortcutsOpen(true)}>Show the shortcuts</button>
          <button type="button" onClick={props.openPalette}>Open the command palette</button>
        </div>
      </Match>
      <Match when={item.id === "signature"}>
        <p>Familiar adds your signature to new messages and replies. Each account has its own.</p>
        <ul class="get-started-accounts">
          <For each={accounts()}>{(a) => (
            <li>
              <span>{a.email} {a.signature_new ? "✓" : ""}</span>
              <button type="button" onClick={() => setSigning(a)}>{a.signature_new ? "Edit signature" : "Add signature"}</button>
            </li>
          )}</For>
        </ul>
      </Match>
      <Match when={item.id === "aliases"}>
        <p>If you send from other addresses on the same account, list them here so the From box offers them.
          Microsoft doesn't tell Familiar about these, so they have to be added by hand. One per line.</p>
        <For each={accounts()}>{(a) => <AliasEditor account={a} save={save} />}</For>
        <Show when={!item.done}>
          <button type="button" class="get-started-skip" onClick={() => tickByHand("aliases")}>I only send from my main address</button>
        </Show>
      </Match>
      <Match when={item.id === "processed"}>
        <p>A Processed folder is where mail goes once you've dealt with it. A tick button on each message moves it there,
          so the inbox holds only what still needs you.</p>
        <For each={accounts()}>{(a) => <ProcessedPicker account={a} save={save} />}</For>
      </Match>
      <Match when={item.id === "spam"}>
        <p>Familiar can ask Claude Code or Codex, already on this computer, whether a message is spam or a scam. The
          message is sent to that tool only when you choose <b>Check for spam or scam</b> on it.</p>
        <For each={accounts()}>{(a) => (
          <label class="get-started-check">
            <input type="checkbox" checked={a.spam_check}
              onChange={(e) => void save(a.name, "spam_check", e.currentTarget.checked,
                e.currentTarget.checked ? `Spam check on for ${a.name}` : `Spam check off for ${a.name}`)} />
            Offer the check for {a.email}
          </label>
        )}</For>
      </Match>
      <Match when={item.id === "agents"}>
        <p>AI agents such as Claude Code can read your mail and write drafts through Familiar. By default they can't send
          or delete. To connect Claude Code, run:</p>
        <p class="get-started-code"><code>{MCP_LINE}</code> <CopyButton text={() => MCP_LINE} label="Copy the command" /></p>
        <p>What agents may do is set in config.toml's <code>[agent]</code> section. See docs/agent.md.</p>
        <Show when={!item.done}><button type="button" onClick={() => tickByHand("agents")}>Done</button></Show>
      </Match>
      <Match when={item.id === "hooks"}>
        <p>For people who script: famd can run a command whenever new mail arrives, with the message as one line of JSON.
          Add a <code>[[hooks]]</code> entry to config.toml. See docs/hooks.md.</p>
        <button type="button" onClick={() => void invoke("open_config").catch((e) => notify(String(e), true))}>Open config.toml</button>
      </Match>
      <Match when={item.id === "backup"}>
        <p>config.toml plus a sign-in rebuilds Familiar on a new computer: your mail comes back from the server. Keep a copy
          somewhere private, such as a private repository. It holds your signatures, so don't make it public.</p>
        <Show when={!item.done}><button type="button" onClick={() => tickByHand("backup")}>I've backed it up</button></Show>
      </Match>
    </Switch>
  );

  return (
    <>
      <dialog class="onboarding-dialog get-started" aria-labelledby="get-started-title"
        ref={(el) => queueMicrotask(() => { if (el.isConnected && !el.open) el.showModal(); })}
        onCancel={(e) => { e.preventDefault(); if (!signing()) props.onClose(); }}>
        <header>
          <h2 id="get-started-title">Get started</h2>
          <button type="button" onClick={props.onClose}><ActionIcon name="close" /> Close</button>
        </header>
        <p class="onboarding-note">None of this is required. Changes go into config.toml; some take effect after a restart,
          which the status bar offers.</p>
        <For each={items()}>{(item) => (
          <details class="get-started-item" classList={{ done: item.done }}>
            <summary>
              <span class="get-started-tick" aria-hidden="true">{item.done ? "✓" : ""}</span>
              {item.title}
              <span class="visually-hidden">{item.done ? " (done)" : ""}</span>
            </summary>
            <div class="get-started-body">{body(item)}</div>
          </details>
        )}</For>
        <footer>
          <label class="get-started-check">
            <input type="checkbox" checked={!onboardingUi().tips_off}
              onChange={(e) => updateOnboardingUi({ tips_off: !e.currentTarget.checked })} />
            Show keyboard tips
          </label>
          <span class="statusbar-spacer" />
          <Show when={!onboardingUi().dismissed}>
            <button type="button" onClick={() => { updateOnboardingUi({ dismissed: true }); props.onClose(); }}>
              Hide from the folder pane
            </button>
          </Show>
        </footer>
      </dialog>
      <Show when={signing()}>{(a) => <SignatureEditor account={a()} onClose={() => setSigning(null)} />}</Show>
    </>
  );
}

type Save = (account: string, key: string, value: unknown, done: string) => Promise<void>;

function AliasEditor(props: { account: AccountFacts; save: Save }) {
  const [text, setText] = createSignal(props.account.aliases.join("\n"));
  const list = () => text().split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  return (
    <div class="get-started-field">
      <label for={`aliases-${props.account.name}`}>{props.account.email}</label>
      <textarea id={`aliases-${props.account.name}`} rows={2} placeholder="other@example.com" value={text()}
        onInput={(e) => setText(e.currentTarget.value)} />
      <button type="button" disabled={list().join("\n") === props.account.aliases.join("\n")}
        onClick={() => void props.save(props.account.name, "aliases", list(), `Addresses saved for ${props.account.name}`)}>
        Save
      </button>
    </div>
  );
}

function ProcessedPicker(props: { account: AccountFacts; save: Save }) {
  const [folders] = createResource(() =>
    run("folder.list", { account: props.account.name }).then((o) => o.folders.filter((f) => f.account === props.account.name)),
  );
  const [choice, setChoice] = createSignal(props.account.processed_folder ?? "");
  return (
    <div class="get-started-field">
      <label for={`processed-${props.account.name}`}>{props.account.email}</label>
      <select id={`processed-${props.account.name}`} value={choice()} onChange={(e) => setChoice(e.currentTarget.value)}>
        <option value="">None</option>
        <Show when={choice() && !folders()?.some((f) => f.path === choice())}>
          <option value={choice()}>{choice()}</option>
        </Show>
        <Show when={folders() && !folders()!.some((f) => f.path === "Processed") && choice() !== "Processed"}>
          <option value="Processed">Processed (a new folder)</option>
        </Show>
        <For each={folders() ?? []}>{(f) => <option value={f.path}>{f.path}</option>}</For>
      </select>
      <button type="button" disabled={choice() === (props.account.processed_folder ?? "")}
        onClick={() => void props.save(props.account.name, "processed_folder", choice() || null,
          choice() ? `Processed folder set for ${props.account.name}` : `Processed folder cleared for ${props.account.name}`)}>
        Save
      </button>
    </div>
  );
}
