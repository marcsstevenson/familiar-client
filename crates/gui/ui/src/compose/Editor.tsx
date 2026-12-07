// The body editor: rich text in a contenteditable with a small toolbar, or a
// plain textarea. Rich editing uses the browser's own editing commands, which
// WebView2 and WebKit both support.
import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { emojiLayer } from "./emoji";
import { ownSignature } from "./html";
import { pasteLink } from "../pasteLink";

type Tool = { cmd: string; label: string; text: string; key?: string; hint?: string };

const TOOLS: Tool[] = [
  { cmd: "bold", label: "Bold (Ctrl+B)", text: "B", key: "b" },
  { cmd: "italic", label: "Italic (Ctrl+I)", text: "I", key: "i" },
  { cmd: "underline", label: "Underline (Ctrl+U)", text: "U", key: "u" },
  { cmd: "strikeThrough", label: "Strikethrough", text: "S" },
  { cmd: "insertUnorderedList", label: "Bulleted list", text: "•", hint: "Type * then Space" },
  { cmd: "insertOrderedList", label: "Numbered list", text: "1.", hint: "Type 1 or 1. then Space" },
  { cmd: "outdent", label: "Decrease indent", text: "⇤" },
  { cmd: "indent", label: "Increase indent", text: "⇥" },
  { cmd: "removeFormat", label: "Clear formatting", text: "T̸" },
];

/** Replace a freshly typed marker in one edit, so Undo restores the literal text and space. */
function startTypedList(event: InputEvent, editor: HTMLElement) {
  if (event.inputType !== "insertText" || event.data !== " " || event.isComposing) return;
  const sel = window.getSelection();
  const node = sel?.anchorNode;
  if (!sel?.isCollapsed || !(node instanceof Text) || !editor.contains(node)) return;
  const offset = sel.anchorOffset;
  if (offset !== node.length || !/^(?:\*|1\.?)[ \u00a0]$/.test(node.data)) return;
  if (node.parentElement?.closest("li, pre, code")) return;

  // A marker can also be in an inline span after text or an image. Check the
  // browser's paragraph boundaries, including lines separated by <br>.
  sel.modify("extend", "forward", "paragraphboundary");
  const atEnd = sel.isCollapsed;
  sel.collapse(node, offset);
  if (!atEnd) return;
  sel.modify("extend", "backward", "paragraphboundary");
  const range = sel.getRangeAt(0);
  if (range.startContainer === node && range.startOffset === 0) {
    const list = node.data.startsWith("*") ? "ul" : "ol";
    if (document.execCommand("insertHTML", false, `<${list}><li><br></li></${list}>`)) return true;
  }
  sel.collapse(node, offset);
}

export function RichEditor(props: {
  ref: (el: HTMLDivElement) => void;
  onInput: () => void;
  onPasteImage: (file: File) => void;
  onPicture: () => void;
  disabled?: boolean;
}) {
  let el!: HTMLDivElement;
  let justStartedList = false;
  let saved: Range | null = null;
  const [linking, setLinking] = createSignal(false);
  const [href, setHref] = createSignal("https://");
  let wrap!: HTMLDivElement;
  let emoji!: HTMLDivElement;
  onMount(() => onCleanup(emojiLayer(el, emoji)));
  // The picture being resized, and where its box sits in the wrap.
  const [picked, setPicked] = createSignal<HTMLImageElement | null>(null);
  const [box, setBox] = createSignal({ left: 0, top: 0, width: 0, height: 0, shown: false, size: "" });
  const [dragging, setDragging] = createSignal(false);
  const place = () => {
    const img = picked();
    if (!img) return;
    if (!el.contains(img)) return setPicked(null);
    const r = img.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    const e = el.getBoundingClientRect();
    // The box needs the corner in view, and stops at the body's top edge.
    const shown = r.bottom > e.top && r.bottom <= e.bottom;
    const top = Math.max(r.top, e.top);
    setBox({ left: r.left - w.left, top: top - w.top, width: r.width, height: r.bottom - top, shown, size: `${Math.round(r.width)} × ${Math.round(r.height)}` });
  };
  const pick = (img: HTMLImageElement | null) => {
    setPicked(img);
    place();
  };
  const onWindowResize = () => place();
  window.addEventListener("resize", onWindowResize);
  onCleanup(() => window.removeEventListener("resize", onWindowResize));
  // Drag the corner: the width follows the pointer, the height keeps the
  // picture's shape. The width goes in the attribute (which Outlook reads)
  // and the style (which beats any width the quoted HTML set).
  const startResize = (e: PointerEvent) => {
    const img = picked();
    if (!img) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = img.getBoundingClientRect().width;
    const max = el.clientWidth;
    setDragging(true);
    const move = (m: PointerEvent) => {
      const w = Math.round(Math.min(max, Math.max(24, w0 + m.clientX - x0)));
      img.setAttribute("width", String(w));
      img.removeAttribute("height");
      img.style.width = `${w}px`;
      img.style.height = "auto";
      place();
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      setDragging(false);
      props.onInput();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  const exec = (cmd: string, value?: string) => {
    el.focus();
    document.execCommand(cmd, false, value);
    props.onInput();
  };
  const startLink = () => {
    const sel = window.getSelection();
    saved = sel && sel.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    setHref("https://");
    setLinking(true);
  };
  const applyLink = () => {
    setLinking(false);
    el.focus();
    if (saved) {
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(saved);
    }
    const url = href().trim();
    if (!url || url === "https://") return;
    if (saved && !saved.collapsed) exec("createLink", url);
    else exec("insertHTML", `<a href="${url.replace(/"/g, "&quot;")}">${url.replace(/</g, "&lt;")}</a>`);
  };

  return (
    <div class="editor-wrap" ref={wrap}>
      <div class="toolbar" role="toolbar" aria-label="Formatting" onMouseDown={(e) => {
        // Keep the selection in the body while a button is pressed.
        if ((e.target as HTMLElement).closest("button")) e.preventDefault();
      }}>
        <For each={TOOLS}>
          {(t) => (
            <button type="button" class={`tool tool-${t.cmd}`} title={t.hint ? `${t.label} (${t.hint})` : t.label} aria-label={t.label} disabled={props.disabled} onClick={() => exec(t.cmd)}>
              {t.text}
            </button>
          )}
        </For>
        <button type="button" class="tool" title="Link" aria-label="Link" disabled={props.disabled} onClick={startLink}>
          🔗
        </button>
        <button type="button" class="tool" title="Picture" aria-label="Insert picture" disabled={props.disabled} onClick={() => props.onPicture()}>
          🖼
        </button>
        <Show when={linking()}>
          <input
            class="link-input"
            aria-label="Link address"
            value={href()}
            ref={(i) => queueMicrotask(() => i.select())}
            onInput={(e) => setHref(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyLink();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setLinking(false);
                el.focus();
              }
            }}
            onBlur={() => setLinking(false)}
          />
        </Show>
      </div>
      <div
        ref={(d) => {
          el = d;
          props.ref(d);
        }}
        class="editor"
        contentEditable={!props.disabled}
        role="textbox"
        aria-multiline="true"
        aria-label="Message body"
        spellcheck={true}
        onInput={(e) => {
          // Undo selects the text that insertHTML replaced. Leave the caret
          // after the space so typing can continue with a literal "1. " or "* ".
          if (justStartedList && e.inputType === "historyUndo") window.getSelection()?.collapseToEnd();
          justStartedList = startTypedList(e, el) === true;
          place();
          props.onInput();
        }}
        onScroll={place}
        onBlur={() => {
          if (!dragging()) setPicked(null);
        }}
        onMouseDown={(e) => pick(e.target instanceof HTMLImageElement ? e.target : null)}
        onKeyDown={(e) => {
          if (props.disabled || e.isComposing || e.altKey) return;
          if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === "Digit7" || e.code === "Digit8")) {
            e.preventDefault();
            exec(e.code === "Digit7" ? "insertOrderedList" : "insertUnorderedList");
            return;
          }
          if (e.key === "Tab" && !e.ctrlKey && !e.metaKey) {
            const sel = window.getSelection();
            const inItem = (n: Node | null) => el.contains(n) && (n instanceof Element ? n : n?.parentElement)?.closest("li");
            if (sel && inItem(sel.anchorNode) && inItem(sel.focusNode)) {
              e.preventDefault();
              exec(e.shiftKey ? "outdent" : "indent");
            }
          }
          if (e.key === "Escape" && picked()) setPicked(null);
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            startLink();
          }
        }}
        onPaste={(e) => {
          const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
          if (files.length) {
            e.preventDefault();
            files.forEach(props.onPasteImage);
          } else {
            pasteLink(e, el);
          }
        }}
      />
      <div class="emoji-layer" ref={emoji} aria-hidden="true" />
      <Show when={picked() && box().shown && !props.disabled}>
        <div
          class="img-resize"
          style={{ left: `${box().left}px`, top: `${box().top}px`, width: `${box().width}px`, height: `${box().height}px` }}
        >
          <div class="img-resize-handle" title="Drag to resize" onPointerDown={startResize} />
          <Show when={dragging()}>
            <span class="img-resize-size">
              {box().size}
            </span>
          </Show>
        </div>
      </Show>
    </div>
  );
}

export function PlainEditor(props: { value: string; onInput: (v: string) => void; disabled?: boolean }) {
  return (
    <div class="editor-wrap">
      <textarea
        class="editor plain"
        aria-label="Message body"
        disabled={props.disabled}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
      />
    </div>
  );
}

/** Puts an image at the caret, or at a point in the window. */
export function insertImage(editor: HTMLElement, src: string, at?: { x: number; y: number }): void {
  const img = document.createElement("img");
  img.src = src;
  img.style.maxWidth = "100%";
  let range: Range | null = null;
  if (at) {
    const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
    range = doc.caretRangeFromPoint?.(at.x, at.y) ?? null;
  } else {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) range = sel.getRangeAt(0);
  }
  if (range && editor.contains(range.startContainer)) {
    range.deleteContents();
    range.insertNode(img);
    range.setStartAfter(img);
    range.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  } else {
    // Above the signature, or at the end.
    const sig = ownSignature(editor);
    const line = document.createElement("div");
    line.append(img);
    if (sig) (sig.previousElementSibling ?? sig).before(line);
    else editor.append(line);
  }
}
