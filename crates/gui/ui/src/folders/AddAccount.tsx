// "Add another account" at the foot of the folder pane: signs in with
// `account.add` (which writes config.toml), then restarts famd and the app so
// both read the new account, as the Welcome screen does.
import { invoke } from "@tauri-apps/api/core";
import { Show, createSignal } from "solid-js";
import { isCommandError, run } from "../api";
import { notify } from "../state";

type Provider = "microsoft" | "gmail";

export function AddAccount() {
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal<Provider | null>(null);
  async function add(provider: Provider) {
    setBusy(provider);
    try {
      await run("account.add", { provider, device_code: false });
      await invoke("restart_app");
    } catch (e) {
      notify("Couldn't add the account: " + (isCommandError(e) ? e.message : String(e)), true);
      setBusy(null);
    }
  }
  return (
    <div class="add-account">
      <Show when={open()} fallback={<button type="button" class="add-account-link" onClick={() => setOpen(true)}>+ Add another account</button>}>
        <Show when={!busy()} fallback={<p class="add-account-wait">Finish signing in in your browser, then come back here.</p>}>
          <div class="add-account-choices" role="group" aria-label="Add an account">
            <button type="button" onClick={() => void add("microsoft")} title="Outlook.com, Hotmail, Live, or a work or school account">Microsoft</button>
            <button type="button" onClick={() => void add("gmail")} title="A Google account">Gmail</button>
            <button type="button" class="add-account-cancel" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </Show>
      </Show>
    </div>
  );
}
