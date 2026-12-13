// The signature editor (onboarding WP OB.7): the compose window's editor in a
// dialog, with tabs for new messages and replies. It saves to the account's
// [accounts.<name>.signature] in config.toml. Pasted HTML is cleaned the way
// compose cleans a quoted message, and small images are embedded.
import { ActionIcon } from "../ActionIcon";
import { Show, createSignal } from "solid-js";
import { RichEditor, insertImage } from "../compose/Editor";
import { bodyOf } from "../compose/html";
import { type AccountFacts, setAccountSetting } from "./getStarted";
import "../compose/compose.css";
import "./get-started.css";

/** Pictures in a signature go into config.toml as data, so they stay small. */
const MAX_IMAGE = 200 * 1024;

export function SignatureEditor(props: { account: AccountFacts; onClose: () => void }) {
  let editor!: HTMLDivElement;
  const initialNew = props.account.signature_new?.trim() ?? "";
  const initialReply = props.account.signature_reply?.trim() ?? "";
  const [tab, setTab] = createSignal<"new" | "reply">("new");
  const [same, setSame] = createSignal(!initialReply || initialReply === initialNew);
  const html = { new: initialNew, reply: initialReply || initialNew };
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);

  const show = (which: "new" | "reply") => {
    html[tab()] = editor.innerHTML;
    setTab(which);
    editor.innerHTML = bodyOf(html[which]);
  };

  function addImage(file: File) {
    if (file.size > MAX_IMAGE) {
      setProblem(`${file.name || "That picture"} is over 200 KB. Signature pictures are stored in config.toml, so use a smaller one.`);
      return;
    }
    const r = new FileReader();
    r.onload = () => insertImage(editor, String(r.result));
    r.readAsDataURL(file);
  }
  let picker!: HTMLInputElement;

  async function save() {
    html[tab()] = editor.innerHTML;
    const clean = (s: string) => {
      const body = bodyOf(s);
      const probe = document.createElement("div");
      probe.innerHTML = body;
      return probe.textContent!.trim() || probe.querySelector("img") ? body : "";
    };
    const newHtml = clean(html.new);
    const replyHtml = same() ? newHtml : clean(html.reply);
    setBusy(true);
    setProblem("");
    try {
      await setAccountSetting(props.account.name, "signature.new", newHtml || null);
      await setAccountSetting(props.account.name, "signature.reply", replyHtml || null);
      props.onClose();
    } catch (e) {
      setProblem(`Couldn't save the signature: ${String(e)}`);
      setBusy(false);
    }
  }

  return (
    <dialog class="onboarding-dialog signature-dialog" aria-labelledby="signature-title"
      ref={(el) => queueMicrotask(() => {
        if (!el.isConnected) return;
        el.showModal();
        editor.innerHTML = bodyOf(html.new);
      })}
      onCancel={(e) => { e.preventDefault(); props.onClose(); }}>
      <header>
        <h2 id="signature-title">Signature for {props.account.email}</h2>
      </header>
      <p class="onboarding-note">
        In Outlook, open a new email, select your signature, copy it, and paste it here. In Gmail, it is under
        Settings, General, Signature.
      </p>
      <div class="signature-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab() === "new"} onClick={() => tab() !== "new" && show("new")}>
          New messages
        </button>
        <Show when={!same()}>
          <button type="button" role="tab" aria-selected={tab() === "reply"} onClick={() => tab() !== "reply" && show("reply")}>
            Replies and forwards
          </button>
        </Show>
        <label class="signature-same">
          <input type="checkbox" checked={same()} onChange={(e) => {
            if (e.currentTarget.checked && tab() === "reply") show("new");
            setSame(e.currentTarget.checked);
          }} />
          Same for replies and forwards
        </label>
      </div>
      <div class="compose compose-main signature-body">
        <RichEditor ref={(el) => (editor = el)} onInput={() => setProblem("")} onPasteImage={addImage}
          onPicture={() => picker.click()} disabled={busy()} />
      </div>
      <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => {
        const f = e.currentTarget.files?.[0];
        if (f) addImage(f);
        e.currentTarget.value = "";
      }} />
      <Show when={problem()}><p class="warn" role="alert">{problem()}</p></Show>
      <footer class="dialog-actions">
        <button type="button" disabled={busy()} onClick={props.onClose}>Cancel</button>
        <button type="button" class="primary" disabled={busy()} onClick={() => void save()}><ActionIcon name="check" /> Save</button>
      </footer>
    </dialog>
  );
}
