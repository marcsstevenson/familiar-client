import { ActionIcon } from "../ActionIcon";
import { Show, createSignal, onMount } from "solid-js";
import type { Row } from "../list/api";
import sharedDomains from "../../../../core/src/shared-mail-domains.txt?raw";

const shared = new Set(sharedDomains.trim().split(/\s+/));

export function PermanentReportDialog(props: {
  row: Row;
  onClose: () => void;
  onConfirm: (target: string, phishing: boolean) => void;
}) {
  const address = props.row.from_addr.trim();
  const domain = address.slice(address.lastIndexOf("@"));
  const sharedDomain = shared.has(domain.slice(1).toLowerCase());
  const [target, setTarget] = createSignal(address);
  const [phishing, setPhishing] = createSignal(false);
  let dialog!: HTMLDialogElement;
  onMount(() => dialog.showModal());

  return <dialog ref={dialog} role="dialog" class="new-event event-dialog" aria-labelledby="permanent-report-title"
    onCancel={e => { e.preventDefault(); props.onClose(); }}>
    <form class="event-body" onSubmit={e => { e.preventDefault(); props.onConfirm(target(), phishing()); }}>
      <h2 id="permanent-report-title">Always report spam or phishing</h2>
      <p>From <strong dir="auto">{address}</strong></p>
      <label>Report as <select value={phishing() ? "phishing" : "spam"}
        onChange={e => setPhishing(e.currentTarget.value === "phishing")}>
        <option value="spam">Spam</option>
        <option value="phishing">Phishing</option>
      </select></label>
      <fieldset>
        <legend>Apply to future messages from</legend>
        <div><label><input type="radio" name="target" checked={target() === address}
          onChange={() => setTarget(address)} /> Only {address}</label></div>
        <div><label><input type="radio" name="target" checked={target() === domain} disabled={sharedDomain}
          onChange={() => setTarget(domain)} /> Anyone at {domain}</label></div>
        <Show when={sharedDomain}><p class="muted">This shared email domain only allows individual address rules.</p></Show>
      </fieldset>
      <p>{props.row.in_junk ? "This message will be marked as read and moved to Trash." : "This message will be reported to your mail provider."}
        {" "}When Familiar sees a match in Spam or Junk for <strong>{props.row.account}</strong>, it will report it, mark it as read and move it to Trash.</p>
      <div class="dialog-actions">
        <button type="button" autofocus onClick={props.onClose}>Cancel</button>
        <button type="submit" class="danger-fill"><ActionIcon name="warning" /> Always report {phishing() ? "phishing" : "spam"}</button>
      </div>
    </form>
  </dialog>;
}
