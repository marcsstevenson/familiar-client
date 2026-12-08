// The compose window (WP 3.4): one draft per window. A draft is saved with the
// same `draft.*` commands as `fam draft`: created on the first save, then
// updated (only the parts changed since the last save), and sent with
// `draft.send`, which waits out the undo-send delay in famd's queue.
//
// The same editor also sits in the main window's reading pane when a draft is
// selected in the list (`inline`), as Outlook does: there it has no title bar
// and no working copy for restart (the draft itself autosaves), and sending or
// discarding takes the draft out of the list instead of closing a window.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { type CommandError, isCommandError, run, type UiInfo } from "../api";
import { TitleBar } from "../TitleBar";
import { openMessage } from "../reading/api";
import { notify, removeFromList } from "../state";
import { quotedHeaders, quotedHtml, quotedRecipients } from "../reading/quoted";
import { type Attachment, createdDraft, loadDraft } from "./draft";
import { PlainEditor, RichEditor, insertImage } from "./Editor";
import { bodyOf, htmlToText, isBlank, ownSignature, plainToRich, serialize, setSignature, showCids } from "./html";
import { type ComposeInfo, type FileInfo, type Identity, composeInfo, fileInfo, pickFiles } from "./ipc";
import { type RecipientField, Recipients, addressOf, looksValid } from "./Recipients";
import { choose, preferences } from "../preferences";
import { type ComposeSpec, inlineSavers, openDraftWindow } from "./spec";
import { type Field, type SigChoice, type WorkingCopy, rememberEditor } from "./recovery";
import "./compose.css";

const MAX_IMAGE = 3 * 1024 * 1024;
const AUTOSAVE_MS = 4000;

const GONE = "This draft was sent or deleted elsewhere. Close or Discard to drop it.";

/** True if the draft a command named no longer exists as a draft. */
function isMissing(e: unknown): boolean {
  return isCommandError(e) && (e.kind === "not_found" || e.message.includes("isn't a draft"));
}

function errorText(e: unknown): string {
  return isCommandError(e) ? e.message : String(e);
}

function sizeText(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function ComposeWindow(props: { info: UiInfo; spec: ComposeSpec; editorId?: string; recovered?: WorkingCopy }) {
  return <Composer {...props} />;
}

/** A draft open for editing in the reading pane. */
export function InlineComposer(props: { draft: number }) {
  return <Composer spec={{ kind: "draft", draft: props.draft }} inline />;
}

function Composer(props: { info?: UiInfo; spec: ComposeSpec; editorId?: string; recovered?: WorkingCopy; inline?: boolean }) {
  const win = getCurrentWindow();
  let root: HTMLDivElement | undefined;
  const editorId = props.editorId ?? crypto.randomUUID();
  let editor: HTMLDivElement | undefined;

  const [settings, setSettings] = createSignal<ComposeInfo>({ identities: [], send_delay_seconds: 10, config_error: null });
  const [loading, setLoading] = createSignal(true);
  /** Days to wait for a reply before the sent message shows in Follow up; 0 for no reminder. */
  const [remindDays, setRemindDays] = createSignal(0);
  const [fatal, setFatal] = createSignal<string | null>(null);
  const [account, setAccount] = createSignal<string | null>(null);
  // An alias of the account to send from; null sends from its own address.
  const [from, setFrom] = createSignal<string | null>(null);
  const [isResponse, setIsResponse] = createSignal(["reply", "forward", "quoted"].includes(props.spec.kind));
  const [opened, setOpened] = createSignal(false); // an existing draft opened here
  const [to, setTo] = createSignal<string[]>([]);
  const [cc, setCc] = createSignal<string[]>([]);
  const [bcc, setBcc] = createSignal<string[]>([]);
  const [pending, setPending] = createSignal({ to: "", cc: "", bcc: "" });
  const recipientInput = (field: RecipientField) => ({
    get pending() { return pending()[field]; },
    onPending: (text: string) => setPending(p => ({ ...p, [field]: text })),
  });
  const [showCc, setShowCc] = createSignal(false);
  const [showBcc, setShowBcc] = createSignal(false);
  const [subject, setSubject] = createSignal("");
  const [mode, setMode] = createSignal<"rich" | "plain">("rich");
  const [plain, setPlain] = createSignal("");
  const [sig, setSig] = createSignal<SigChoice>(props.spec.kind === "new" ? "new" : "reply");
  // A reopened draft may still contain a signature removed from account settings.
  const [savedSignature, setSavedSignature] = createSignal<string | null>(null);
  const [attachments, setAttachments] = createSignal<Attachment[]>([]);
  const [draftId, setDraftId] = createSignal<number | null>(null);
  const [status, setStatus] = createSignal("");
  const [problem, setProblem] = createSignal<string | null>(null);
  // The draft behind this window was sent or deleted somewhere else.
  const [gone, setGone] = createSignal(false);
  const [dropping, setDropping] = createSignal(false);
  const [outside, setOutside] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal<{ op: number; at: number; later?: Date } | null>(null);
  const [laterOpen, setLaterOpen] = createSignal(false);
  const [laterText, setLaterText] = createSignal("");
  // A send-later time waiting on the outside-recipients question.
  let pendingAt: Date | undefined;
  const [now, setNow] = createSignal(Date.now());
  // A save is waiting on the engine: the From account can't change under it.
  const [inFlight, setInFlight] = createSignal(false);

  // What changed since the last save, and attachments to take off.
  const edited = new Set<Field>();
  let removals: string[] = [];
  let generation = 0;
  let savedGeneration = 0;
  let saving: Promise<void> = Promise.resolve();
  let timer: number | undefined;
  let closing = false;
  const [revision, setRevision] = createSignal(0);
  createEffect(() => {
    revision();
    if (props.inline || loading() || fatal() || closing) return;
    void rememberEditor(editorId, {
      spec: props.spec, draftId: draftId(), account: account(), from: from(),
      to: to(), cc: cc(), bcc: bcc(), pending: pending(), showCc: showCc(), showBcc: showBcc(),
      subject: subject(), mode: mode(), body: mode() === "rich" ? editor!.innerHTML : plain(),
      signature: sig(), attachments: attachments(), remindDays: remindDays(),
      edited: [...edited], removals: [...removals], dirty: generation !== savedGeneration, sending: sending(),
    }).catch(e => setProblem("Couldn't save the editor for restart: " + errorText(e)));
  });

  const identity = (key = account()): Identity | undefined =>
    settings().identities.find((i) => i.key.toLowerCase() === key?.toLowerCase());
  const sigHtml = (choice = sig(), key = account()): string | null => {
    const id = identity(key);
    if (choice === "none") return null;
    return (choice === "new" ? id?.signature_new : id?.signature_reply) ||
      (choice === sig() && key === account() ? savedSignature() : null);
  };
  const selectedSignature = () => sigHtml() ? sig() : "none";
  const sigText = (choice = sig(), key = account()) => {
    const h = sigHtml(choice, key);
    return h ? htmlToText(h) : null;
  };
  const dirty = () => generation !== savedGeneration;
  // A saved draft can move to another account only by saving it afresh there,
  // which needs every attachment's file; a reply keeps its account.
  const canSwitchAccount = createMemo(
    () => !isResponse() && !opened() && attachments().every((a) => a.path !== undefined || draftId() === null),
  );

  const touch = (...fields: Field[]) => {
    fields.forEach((f) => edited.add(f));
    generation++;
    setRevision(n => n + 1);
    setStatus("");
    clearTimeout(timer);
    timer = window.setTimeout(() => void save(), AUTOSAVE_MS);
  };

  const body = (): { body: string; html: boolean } =>
    mode() === "rich" ? { body: serialize(editor!), html: true } : { body: plain(), html: false };
  const blank = () =>
    to().length + cc().length + bcc().length === 0 &&
    subject().trim() === "" &&
    attachments().length === 0 &&
    (mode() === "rich" ? isBlank(editor!) : plain().trim() === "" || plain().trim() === (sigText() ?? "").trim());

  /** Saves what changed. Saves run one after another. */
  function save(): Promise<void> {
    clearTimeout(timer);
    saving = saving.then(saveNow, saveNow);
    return saving;
  }

  async function saveNow(): Promise<void> {
    const gen = generation;
    const id = draftId();
    if (gone()) return;
    if (id !== null && !dirty()) return;
    if (id === null && blank()) return;
    const fresh = attachments().filter((a) => a.path !== undefined);
    const attach = fresh.map((a) => a.path!);
    const removing = [...removals];
    setStatus("Saving.");
    setInFlight(true);
    try {
      if (id === null) {
        const out = await run("draft.create", {
          account: account(),
          from: from(),
          to: to(),
          cc: cc(),
          bcc: bcc(),
          subject: subject(),
          ...body(),
          attach,
          no_signature: true,
        });
        setDraftId(createdDraft(out));
      } else {
        const line = (v: string[]) => (v.length ? v : [""]);
        await run("draft.update", {
          draft: id,
          ...(edited.has("from") ? { from: from() ?? identity()?.email ?? null } : {}),
          ...(edited.has("to") ? { to: line(to()) } : {}),
          ...(edited.has("cc") ? { cc: line(cc()) } : {}),
          ...(edited.has("bcc") ? { bcc: line(bcc()) } : {}),
          ...(edited.has("subject") ? { subject: subject() } : {}),
          ...(edited.has("body") ? body() : {}),
          attach,
          remove_attachment: removing,
        });
      }
      // Files are on the draft now; they need no path from here on.
      removals = removals.slice(removing.length);
      setAttachments((list) => list.map((a) => (fresh.includes(a) ? { name: a.name, size: a.size } : a)));
      if (generation === gen) edited.clear();
      savedGeneration = gen;
      setRevision(n => n + 1);
      setProblem(null);
      setStatus("Saved");
    } catch (e) {
      setStatus("");
      if (id !== null && isMissing(e)) {
        setGone(true);
        setProblem(GONE);
      } else {
        setProblem(`Not saved: ${errorText(e)}`);
      }
      throw e;
    } finally {
      setInFlight(false);
    }
  }

  // --- opening -------------------------------------------------------------

  async function openDraft(id: number, fresh: boolean, source?: number) {
    const d = await loadDraft(id, bodyOf, source);
    setDraftId(id);
    setAccount(d.account);
    const own = identity(d.account)?.email;
    setFrom(own && d.from && d.from.toLowerCase() !== own.toLowerCase() ? d.from : null);
    setSubject(d.subject);
    setTo(d.to);
    setCc(d.cc);
    setBcc(d.bcc ?? []);
    setShowCc(d.cc.length > 0);
    setShowBcc((d.bcc ?? []).length > 0);
    setAttachments(d.attachments);
    // Swap in the images before the body is shown, so no `cid:` link is fetched.
    const doc = new DOMParser().parseFromString(d.html, "text/html");
    showCids(doc.body, d.images);
    editor!.innerHTML = doc.body.innerHTML;
    if (fresh) {
      // A new reply or forward: the signature goes above the quote, and is
      // saved straight away.
      setSignature(editor!, sigHtml());
      touch("body");
    } else {
      const s = ownSignature(editor!);
      const text = s ? htmlToText(s.innerHTML).trim() : null;
      setSig(!s ? "none" : text === sigText("reply")?.trim() ? "reply" : "new");
    }
  }

  onMount(async () => {
    try {
      const info = await composeInfo();
      setSettings(info);
      const spec = props.spec;
      const copy = props.recovered;
      if (copy) {
        setDraftId(copy.draftId);
        setOpened(spec.kind === "draft");
        setAccount(copy.account);
        setFrom(copy.from);
        setTo(copy.to);
        setCc(copy.cc);
        setBcc(copy.bcc);
        setPending(copy.pending);
        setShowCc(copy.showCc);
        setShowBcc(copy.showBcc);
        setSubject(copy.subject);
        setMode(copy.mode);
        if (copy.mode === "rich") editor!.innerHTML = bodyOf(copy.body);
        else setPlain(copy.body);
        setSig(copy.signature);
        setAttachments(copy.attachments);
        setRemindDays(copy.remindDays);
        removals = copy.removals;
        setSending(copy.sending);
        if (copy.dirty && !copy.sending) touch(...copy.edited);
      } else if (spec.kind === "new") {
        const ids = info.identities;
        const def = defaultFrom(ids);
        const pick = spec.account ? ids.find((i) => i.key === spec.account || i.email === spec.account) : def?.i ?? ids[0];
        setAccount(pick?.key ?? spec.account ?? null);
        // The default address, when it belongs to the account this message is on.
        if (def && def.i === pick && def.addr.toLowerCase() !== pick.email.toLowerCase()) setFrom(def.addr);
        setTo(spec.to ?? []);
        editor!.innerHTML = "<div><br></div>";
        setSignature(editor!, sigHtml());
      } else if (spec.kind === "draft") {
        setOpened(true);
        // An inline editor of this draft that just closed may still be saving.
        if (props.inline) await inlineSavers.get(spec.draft)?.().catch(() => {});
        await openDraft(spec.draft, false);
      } else if (spec.kind === "quoted") {
        // An embedded header has no server message ID. Start a draft on the
        // containing account using only the selected header and its history.
        const view = await openMessage(spec.message, true, false);
        const doc = new DOMParser().parseFromString(view.html ?? "", "text/html");
        const header = quotedHeaders(doc)[spec.index];
        if (!header) throw new Error("The quoted message could not be found.");
        setAccount(view.message.account);
        const { to, cc, alias } = quotedRecipients(header, spec.action, identity());
        setFrom(alias ?? null);
        setTo(to);
        setCc(cc);
        setShowCc(cc.length > 0);
        const prefix = spec.action === "forward" ? "FW:" : "RE:";
        setSubject(header.subject.toUpperCase().startsWith(prefix) ? header.subject : `${prefix} ${header.subject}`);
        editor!.innerHTML = `<div><br></div><hr><div id="divRplyFwdMsg">${bodyOf(quotedHtml(doc, header))}</div>`;
        setSignature(editor!, sigHtml());
        touch("body");
      } else {
        const out =
          spec.kind === "reply"
            ? await run("draft.reply", { message: spec.message, all: spec.all ?? false, body: "", html: true, no_signature: true })
            : await run("draft.forward", { message: spec.message, body: "", html: true, no_signature: true });
        const id = createdDraft(out);
        if (id === null) throw new Error("the draft wasn't made");
        setIsResponse(true);
        await openDraft(id, true, spec.message);
      }
      if ((copy || spec.kind === "draft") && mode() === "rich" && sig() !== "none" && !sigHtml()) {
        setSavedSignature(ownSignature(editor!)?.innerHTML ?? null);
      }
      setLoading(false);
      // Inline, the list keeps the keys (j/k move on to the next draft).
      if (!props.inline) placeCaret();
    } catch (e) {
      setFatal(errorText(e));
      setLoading(false);
    }
  });

  function placeCaret() {
    if (props.spec.kind === "new" && to().length === 0) return; // To has autofocus
    // The first line: the innermost leading <div>, above any signature.
    let first: Element | undefined = editor;
    while (first?.firstElementChild?.tagName === "DIV" && first.firstElementChild.id !== "Signature") first = first.firstElementChild;
    if (!first) return;
    // An empty reply div collapses, so WebView paints its caret below the rule.
    if (first.matches("div:empty") && first.nextElementSibling?.tagName === "HR") {
      first.append(document.createElement("br"));
    }
    editor!.focus();
    const r = document.createRange();
    r.setStart(first, 0);
    r.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  }

  // --- identity and signature ---------------------------------------------

  /** A From choice: `<account key>\n<address>`. */
  const fromValue = (key: string, addr: string) => `${key}\n${addr}`;
  const fromChoices = () => settings().identities.flatMap((i) => [i.email, ...i.aliases].map((addr) => ({ i, addr })));

  /** The configured default From, if it is still one of the choices. */
  function defaultFrom(ids = settings().identities) {
    const want = preferences().default_from?.toLowerCase();
    if (!want) return undefined;
    for (const i of ids) {
      const addr = [i.email, ...i.aliases].find((a) => a.toLowerCase() === want);
      if (addr) return { i, addr };
    }
    return undefined;
  }
  /** The address this message is sent from now. */
  const currentFrom = () => from() ?? identity()?.email;
  const isDefaultFrom = () => {
    const d = defaultFrom();
    return !!d && d.addr.toLowerCase() === currentFrom()?.toLowerCase();
  };

  function chooseFrom(value: string) {
    const [key, addr] = value.split("\n");
    if (key === undefined || addr === undefined) return;
    if (key !== account()) switchAccount(key);
    const own = identity()?.email.toLowerCase();
    const next = addr.toLowerCase() === own ? null : addr;
    if (next === from()) return;
    setFrom(next);
    touch("from");
  }

  function switchAccount(key: string) {
    const before = account();
    if (key === before) return;
    const oldSig = sigText(sig(), before);
    setSavedSignature(null);
    setAccount(key);
    setFrom(null);
    applySignature(oldSig);
    const id = draftId();
    if (id !== null) {
      // Saved under the old account: save afresh under the new one and take
      // the old draft away.
      setDraftId(null);
      void run("mail.delete", { messages: [id] }).catch((e) => setProblem(`The old draft is still in Drafts: ${errorText(e)}`));
    }
    touch("to", "cc", "bcc", "subject", "body");
  }

  /** Puts the current account's chosen signature in, replacing the old one. */
  function applySignature(oldText: string | null) {
    if (mode() === "rich") {
      setSignature(editor!, sigHtml());
    } else {
      const next = sigText() ?? "";
      const text = plain();
      if (oldText && text.includes(oldText)) setPlain(text.replace(oldText, next).replace(/\n+$/, next ? "" : "\n"));
      else if (next) setPlain(`${text.replace(/\n+$/, "")}\n\n${next}`);
    }
  }

  function chooseSignature(choice: SigChoice) {
    if (choice === selectedSignature() || (choice !== "none" && !sigHtml(choice))) return;
    const oldText = sigText();
    setSavedSignature(null);
    setSig(choice);
    applySignature(oldText);
    touch("body");
  }

  function switchMode(next: "rich" | "plain") {
    if (next === mode()) return;
    if (next === "plain") {
      setPlain(htmlToText(serialize(editor!)));
      setMode("plain");
    } else {
      const html = plainToRich(plain(), sigText(), sigHtml());
      setMode("rich");
      editor!.innerHTML = html || "<div><br></div>";
    }
    touch("body");
  }

  // --- attachments and images ----------------------------------------------

  function addFiles(files: FileInfo[], at?: { x: number; y: number }) {
    const bad = files.filter((f) => f.problem);
    if (bad.length) setProblem(bad.map((f) => `${f.name}: ${f.problem}`).join("; "));
    const ok = files.filter((f) => !f.problem);
    const overBody = at && editor && mode() === "rich" && editor.contains(document.elementFromPoint(at.x, at.y));
    const images = overBody ? ok.filter((f) => f.image) : [];
    for (const f of images) insertImage(editor!, f.image!, at);
    const rest = ok.filter((f) => !images.includes(f));
    if (rest.length) setAttachments((list) => [...list, ...rest.map((f) => ({ name: f.name, size: f.size, path: f.path }))]);
    if (images.length || rest.length) touch("body");
  }

  function removeAttachment(a: Attachment) {
    setAttachments((list) => list.filter((x) => x !== a));
    if (a.path === undefined) removals.push(a.id ?? a.name);
    touch();
  }

  function pasteImage(file: File) {
    if (file.size > MAX_IMAGE) {
      setProblem(`${file.name || "That image"} is over 3 MB; attach it as a file instead`);
      return;
    }
    const r = new FileReader();
    r.onload = () => {
      insertImage(editor!, String(r.result));
      touch("body");
    };
    r.readAsDataURL(file);
  }

  async function pickPicture() {
    const files = await pickFiles();
    const images = files.filter((f) => f.image && !f.problem);
    images.forEach((f) => insertImage(editor!, f.image!));
    if (images.length) touch("body");
    if (images.length < files.length) setProblem("Only images of up to 3 MB go in the body; attach other files instead");
  }

  // --- sending --------------------------------------------------------------

  async function send(opts: { yes?: boolean; at?: Date } = {}) {
    setProblem(null);
    setLaterOpen(false);
    pendingAt = opts.at;
    if (to().length + cc().length + bcc().length === 0) {
      setProblem("Add someone to send it to");
      return;
    }
    const bad = [...to(), ...cc(), ...bcc()].filter((r) => !looksValid(r));
    if (bad.length) {
      setProblem(`Check ${bad.join(", ")}`);
      return;
    }
    if (gone()) {
      setProblem(GONE);
      return;
    }
    try {
      if (draftId() === null || dirty()) await save();
      const out = await run("draft.send", {
        draft: draftId()!,
        yes: opts.yes ?? false,
        ...(remindDays() > 0 ? { remind_days: remindDays() } : {}),
        ...(opts.at ? { at: opts.at.toISOString() } : {}),
      });
      const op = out.ops.find((o) => o.kind === "send_draft");
      if (op?.id && op.not_before) {
        setSending({ op: op.id, at: Date.parse(op.not_before), later: opts.at });
      } else {
        await finish();
      }
    } catch (e) {
      if (isCommandError(e) && (e as CommandError).kind === "confirmation_required") setOutside(e.message);
      else if (!problem()) setProblem(`Not sent: ${errorText(e)}`);
    }
  }

  function moveRecipient(source: RecipientField, destination: RecipientField, mailbox: string) {
    const rows = { to, cc, bcc };
    const setters = { to: setTo, cc: setCc, bcc: setBcc };
    const index = rows[source]().indexOf(mailbox);
    if (source === destination || index < 0) return;
    const address = addressOf(mailbox).toLowerCase();
    if (!rows[destination]().some((item) => addressOf(item).toLowerCase() === address)) {
      setters[destination]((items) => [...items, mailbox]);
    }
    setters[source]((items) => items.filter((_, i) => i !== index));
    if (destination === "cc") setShowCc(true);
    if (destination === "bcc") setShowBcc(true);
    touch(source, destination);
  }

  /** Many outside people would see each other: put them in Bcc and yourself in To. */
  async function moveToBcc() {
    setOutside(null);
    setBcc([...bcc(), ...to(), ...cc()]);
    setTo([identity()?.email ?? ""].filter(Boolean));
    setCc([]);
    setShowBcc(true);
    touch("to", "cc", "bcc");
    await send({ at: pendingAt });
  }

  /** Send later: the server holds it and sends it at `at`, even with the PC off. */
  function sendLater(at: Date) {
    if (!(at.getTime() > Date.now() + 60_000)) {
      setProblem("Pick a time at least a minute from now");
      return;
    }
    void send({ at });
  }

  function sendLaterTyped() {
    const t = laterText();
    if (!t) {
      setProblem("Pick a date and time");
      return;
    }
    sendLater(new Date(t));
  }

  async function undoSend() {
    const s = sending();
    if (!s) return;
    try {
      await run("ops.cancel", { id: s.op });
      setSending(null);
      setStatus(s.later ? "Not scheduled; the draft is still in Drafts" : "Not sent; the draft is still in Drafts");
    } catch (e) {
      setProblem(`Too late to undo: ${errorText(e)}`);
    }
  }

  const tick = window.setInterval(() => {
    setNow(Date.now());
    const s = sending();
    if (s && Date.now() >= s.at && !closing) void finish();
  }, 250);
  onCleanup(() => {
    clearInterval(tick);
    clearTimeout(timer);
  });

  async function finish() {
    closing = true;
    if (props.inline) {
      // Sent (or scheduled): the list moves on from the draft.
      const id = draftId();
      if (id !== null) void removeFromList(id, sending()?.later ? "Scheduled" : "Sent", () => Promise.resolve());
      return;
    }
    await rememberEditor(editorId);
    await win.destroy();
  }

  /** Saves, then edits the draft in a window of its own. */
  async function popOut() {
    const id = draftId();
    if (id === null) return;
    try {
      await openDraftWindow(id);
    } catch (e) {
      setProblem(`Couldn't open a window: ${errorText(e)}`);
    }
  }

  /** Saves the text of a draft that went away as a new draft. */
  function keepAsNew() {
    setGone(false);
    setProblem(null);
    setDraftId(null);
    setOpened(false);
    // Attachments that were only on the old draft went with it.
    setAttachments((list) => list.filter((a) => a.path !== undefined));
    removals = [];
    touch("from", "to", "cc", "bcc", "subject", "body");
    void save().catch(() => {});
  }

  async function discard() {
    clearTimeout(timer);
    const id = draftId();
    closing = true;
    try {
      await saving.catch(() => {});
      const target = draftId() ?? id;
      if (props.inline) {
        if (target !== null && !gone()) void removeFromList(target, "Discarded", () => run("mail.delete", { messages: [target] }));
        return;
      }
      if (!gone() && target) await run("mail.delete", { messages: [target] });
    } catch (e) {
      // Already gone (sent or deleted elsewhere): nothing left to discard.
      if (isMissing(e)) return finish();
      closing = false;
      setProblem(`Not discarded: ${errorText(e)}`);
      return;
    }
    await finish();
  }

  // --- window events --------------------------------------------------------

  // Inline: selecting another message saves what was typed, and a window
  // opened for this draft waits for that save.
  if (props.inline) {
    const id = draftId;
    const flush = () => (!gone() && !closing && dirty() ? save() : saving.catch(() => {}));
    createEffect(on(id, (now, was) => {
      if (was != null) inlineSavers.delete(was);
      if (now != null) inlineSavers.set(now, flush);
    }));
    onCleanup(() => {
      const now = id();
      // The editor is gone: say so rather than drop the text silently.
      const last = flush().catch((e) => notify(`The draft wasn't saved: ${errorText(e)}`, true));
      if (now == null || inlineSavers.get(now) !== flush) return;
      // The next editor of this draft (back to it, or Pop out) loads after this save.
      const waiting = () => last;
      inlineSavers.set(now, waiting);
      void last.then(() => { if (inlineSavers.get(now) === waiting) inlineSavers.delete(now); });
    });
  }

  onMount(async () => {
    const stopClose = props.inline ? () => {} : await win.onCloseRequested(async (e) => {
      e.preventDefault();
      try {
        if (!gone() && !loading() && !fatal() && !sending() && (dirty() || (draftId() === null && !blank()))) await save();
        await finish();
      } catch (err) {
        closing = false;
        setProblem(errorText(err));
      }
    });
    const stopDrop = await getCurrentWebview().onDragDropEvent(async (e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") setDropping(!props.inline);
      else if (p.type === "leave") setDropping(false);
      else if (p.type === "drop") {
        setDropping(false);
        if (sending() || loading()) return;
        const scale = window.devicePixelRatio || 1;
        const at = { x: p.position.x / scale, y: p.position.y / scale };
        // Inline, only files dropped on the editor are for it.
        if (props.inline && !root?.contains(document.elementFromPoint(at.x, at.y))) return;
        addFiles(await fileInfo(p.paths), at);
      }
    });
    onCleanup(() => {
      stopClose();
      stopDrop();
    });
  });

  const onKeyDown = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "Enter") {
      e.preventDefault();
      void send();
    } else if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save().catch(() => {});
    }
  };

  const title = () => subject().trim() || (isResponse() ? "Reply" : "New message");
  const fromLabel = (i: Identity, addr = i.email) => (i.display_name ? `${i.display_name} <${addr}>` : addr);
  const busy = () => loading() || sending() !== null;

  return (
    <div ref={root} class="compose" classList={{ app: !props.inline, "compose-inline": props.inline }} onKeyDown={onKeyDown}
      role={props.inline ? "region" : undefined} aria-label={props.inline ? "Edit draft" : undefined}>
      <Show when={!props.inline && props.info}>{(info) => <TitleBar platform={info().platform} title={title()} />}</Show>
      <main class="compose-main" aria-busy={loading()}>
        <Show when={fatal()}>
          {(f) => <div class="compose-fatal" role="alert">This message can't be opened: {f()}</div>}
        </Show>
        <div class="compose-actions">
          <button type="button" class="primary" disabled={busy() || !!fatal()} onClick={() => void send()} title="Send (Ctrl+Enter)">
            Send
          </button>
          <button type="button" disabled={busy() || !!fatal()} onClick={() => setLaterOpen(!laterOpen())} title="Send later: the server sends it at the time you pick, even with this PC off" aria-expanded={laterOpen()}>
            Later…
          </button>
          <button type="button" disabled={busy() || !!fatal()} onClick={() => void pickFiles().then((f) => addFiles(f))} title="Attach files">
            Attach
          </button>
          <button type="button" disabled={busy()} onClick={() => void discard()} title="Delete this draft">
            Discard
          </button>
          <Show when={props.inline}>
            <button type="button" disabled={busy() || !!fatal() || gone()} onClick={() => void popOut()} title="Edit in a window of its own">
              Pop out
            </button>
          </Show>
          <span class="compose-spacer" />
          <label class="compose-select" title="If nobody replies in time, the message shows in Follow up">
            <span>Remind me</span>
            <select value={remindDays()} disabled={busy()} onChange={(e) => setRemindDays(Number(e.currentTarget.value))}>
              <option value="0">Never</option>
              <option value="1">No reply in 1 day</option>
              <option value="3">No reply in 3 days</option>
              <option value="7">No reply in 1 week</option>
            </select>
          </label>
          <label class="compose-select">
            <span>Format</span>
            <select value={mode()} disabled={busy()} onChange={(e) => switchMode(e.currentTarget.value as "rich" | "plain")}>
              <option value="rich">Rich text</option>
              <option value="plain">Plain text</option>
            </select>
          </label>
          <label class="compose-select">
            <span>Signature</span>
            <select value={selectedSignature()} disabled={busy() || !(sigHtml("new") || sigHtml("reply"))} onChange={(e) => chooseSignature(e.currentTarget.value as SigChoice)}>
              <option value="new" disabled={!sigHtml("new")}>New message</option>
              <option value="reply" disabled={!sigHtml("reply")}>Reply</option>
              <option value="none">None</option>
            </select>
          </label>
        </div>

        <div class="compose-fields">
          <div class="compose-field">
            <label class="compose-label" for="compose-from">From</label>
            <Show
              when={fromChoices().length > 1 || (account() && !identity())}
              fallback={<span class="compose-from">{identity() ? fromLabel(identity()!) : account() ?? "No account in config.toml"}</span>}
            >
              <select
                id="compose-from"
                value={identity() ? fromValue(identity()!.key, from() ?? identity()!.email) : account() ?? ""}
                disabled={busy() || inFlight()}
                title={canSwitchAccount() ? "" : "A reply or a saved draft stays on its account"}
                onChange={(e) => chooseFrom(e.currentTarget.value)}
              >
                <Show when={account() && !identity()}>
                  <option value={account()!}>{account()}</option>
                </Show>
                <For each={fromChoices()}>
                  {(c) => (
                    <option value={fromValue(c.i.key, c.addr)} disabled={c.i.key !== identity()?.key && !canSwitchAccount()}>
                      {fromLabel(c.i, c.addr)}
                    </option>
                  )}
                </For>
              </select>
            </Show>
            <Show when={fromChoices().length > 1 && identity()}>
              <button
                type="button"
                class="link compose-default-from"
                disabled={isDefaultFrom()}
                title={isDefaultFrom() ? "New messages start from this address" : "Start new messages from this address"}
                onClick={() => choose({ default_from: currentFrom() })}
              >
                {isDefaultFrom() ? "Default" : "Make default"}
              </button>
            </Show>
            <span class="compose-spacer" />
            <Show when={!showCc()}>
              <button type="button" class="link" data-recipient-field="cc" onClick={() => setShowCc(true)}>Cc</button>
            </Show>
            <Show when={!showBcc()}>
              <button type="button" class="link" data-recipient-field="bcc" onClick={() => setShowBcc(true)}>Bcc</button>
            </Show>
          </div>
          <Recipients {...recipientInput("to")} label="To" onMove={(r, dest) => moveRecipient("to", dest, r)} value={to()} account={account() ?? undefined} autofocus={props.spec.kind === "new" && !props.spec.to?.length} onChange={(v) => { setTo(v); touch("to"); }} />
          <Show when={showCc()}>
            <Recipients {...recipientInput("cc")} label="Cc" onMove={(r, dest) => moveRecipient("cc", dest, r)} value={cc()} account={account() ?? undefined} onChange={(v) => { setCc(v); touch("cc"); }} />
          </Show>
          <Show when={showBcc()}>
            <Recipients {...recipientInput("bcc")} label="Bcc" onMove={(r, dest) => moveRecipient("bcc", dest, r)} value={bcc()} account={account() ?? undefined} onChange={(v) => { setBcc(v); touch("bcc"); }} />
          </Show>
          <div class="compose-field">
            <label class="compose-label" for="compose-subject">Subject</label>
            <input
              id="compose-subject"
              class="compose-subject"
              value={subject()}
              disabled={busy()}
              onInput={(e) => {
                setSubject(e.currentTarget.value);
                touch("subject");
              }}
            />
          </div>
        </div>

        <Show when={attachments().length > 0}>
          <ul class="attachments" aria-label="Attachments">
            <For each={attachments()}>
              {(a) => (
                <li class="attachment" title={a.path ?? a.name}>
                  <span class="attachment-name">{a.name}</span>
                  <span class="attachment-size">{sizeText(a.size)}</span>
                  <button type="button" class="chip-remove" aria-label={`Remove ${a.name}`} disabled={busy()} onClick={() => removeAttachment(a)}>
                    x
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={props.spec.kind === "forward"}>
          <p class="compose-note">The original's attachments go with it.</p>
        </Show>

        <div class="compose-body" classList={{ hidden: mode() !== "rich" }}>
          <RichEditor ref={(el) => (editor = el)} onInput={() => touch("body")} onPasteImage={pasteImage} onPicture={() => void pickPicture()} disabled={busy()} />
        </div>
        <Show when={mode() === "plain"}>
          <div class="compose-body">
            <PlainEditor value={plain()} disabled={busy()} onInput={(v) => { setPlain(v); touch("body"); }} />
          </div>
        </Show>

        <Show when={dropping()}>
          <div class="drop-hint" aria-hidden="true">Drop on the text to put a picture in it, anywhere else to attach</div>
        </Show>

        <Show when={laterOpen()}>
          <div class="compose-dialog compose-later" role="dialog" aria-label="Send later">
            <p>Send later. The server holds it and sends it then, even with this PC off.</p>
            <div class="compose-dialog-buttons">
              <For each={laterChoices()}>
                {(c) => <button type="button" onClick={() => sendLater(c.at)}>{c.label}</button>}
              </For>
            </div>
            <div class="compose-dialog-buttons">
              <input type="datetime-local" aria-label="Date and time" value={laterText()} onInput={(e) => setLaterText(e.currentTarget.value)} />
              <button type="button" class="primary" onClick={sendLaterTyped}>Schedule</button>
              <button type="button" onClick={() => setLaterOpen(false)}>Cancel</button>
            </div>
          </div>
        </Show>

        <Show when={outside()}>
          {(m) => (
            <div class="compose-dialog" role="alertdialog" aria-label="Outside recipients">
              <p>{m()}</p>
              <p>Put them in Bcc so they can't see each other's addresses?</p>
              <div class="compose-dialog-buttons">
                <button type="button" class="primary" onClick={() => void moveToBcc()}>Move to Bcc and send</button>
                <button type="button" onClick={() => { setOutside(null); void send({ yes: true, at: pendingAt }); }}>Send anyway</button>
                <button type="button" onClick={() => setOutside(null)}>Cancel</button>
              </div>
            </div>
          )}
        </Show>
      </main>
      <footer class="statusbar" role="status">
        <Show when={sending()} fallback={<span classList={{ warn: !!problem() }}>{problem() ?? status() ?? ""}</span>}>
          {(s) => (
            <>
              <span>
                {s().later ? `Scheduling for ${whenLabel(s().later!)} in ` : "Sending in "}
                {Math.max(0, Math.ceil((s().at - now()) / 1000))} s
              </span>
              <button type="button" class="link" onClick={() => void undoSend()}>Undo</button>
            </>
          )}
        </Show>
        <Show when={gone()}>
          <button type="button" class="link" onClick={keepAsNew} title="Save this text as a new draft in Drafts">Keep as new draft</button>
        </Show>
        <span class="statusbar-spacer" />
        <Show when={settings().config_error}>{(e) => <span class="warn">Config: {e()}</span>}</Show>
      </footer>
    </div>
  );
}

/** The quick send-later choices: in an hour, tomorrow 8am, Monday 8am. */
function laterChoices(): { label: string; at: Date }[] {
  const now = new Date();
  const at8 = (days: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(8, 0, 0, 0);
    return d;
  };
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  const out = [
    { label: "In 1 hour", at: new Date(now.getTime() + 3_600_000) },
    { label: "Tomorrow 8am", at: at8(1) },
  ];
  if (toMonday > 1) out.push({ label: "Monday 8am", at: at8(toMonday) });
  return out;
}

function whenLabel(d: Date): string {
  return d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
