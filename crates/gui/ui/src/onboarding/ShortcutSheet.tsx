// The `?` sheet: every action that has a key, as bound now (config.toml's
// [keys] can change them), with a filter box.
import { ActionIcon } from "../ActionIcon";
import { For, createSignal, onMount } from "solid-js";
import { allActions, keyFor, keysOf } from "../actions/registry";
import { updateOnboardingUi } from "./getStarted";
import "./get-started.css";

export function ShortcutSheet(props: { onClose: () => void }) {
  const [filter, setFilter] = createSignal("");
  onMount(() => updateOnboardingUi({ sheet_opened: true }));
  const rows = () => {
    const f = filter().trim().toLowerCase();
    return allActions()
      .map((a) => ({ title: a.title, keys: keysOf(a) }))
      .filter((r) => r.keys.length > 0 && (!f || `${r.title} ${r.keys.join(" ")}`.toLowerCase().includes(f)))
      .sort((a, b) => a.title.localeCompare(b.title));
  };
  return (
    <dialog class="onboarding-dialog shortcut-sheet" aria-labelledby="shortcuts-title"
      ref={(el) => queueMicrotask(() => { if (el.isConnected) el.showModal(); })}
      onCancel={(e) => { e.preventDefault(); props.onClose(); }}>
      <header>
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <button type="button" onClick={props.onClose}><ActionIcon name="close" /> Close</button>
      </header>
      <p class="onboarding-note">
        <kbd>{keyFor("palette") ?? "Ctrl+K"}</kbd> reaches every command, including the ones with no key, and shows
        the <code>fam</code> command that does the same.
      </p>
      <input type="search" class="shortcut-filter" placeholder="Filter" aria-label="Filter shortcuts" autofocus
        value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
      <table class="shortcut-table">
        <tbody>
          <For each={rows()}>
            {(r) => (
              <tr>
                <td>{r.title}</td>
                <td><For each={r.keys}>{(k, i) => <>{i() > 0 && " or "}<kbd>{k}</kbd></>}</For></td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </dialog>
  );
}
