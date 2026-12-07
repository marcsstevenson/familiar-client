// Emoji in the dark-theme editor. The dark theme shows the body through an
// invert filter (see .editor in compose.css), which turns a yellow face brown.
// A filter can't be undone for one glyph inside it, so each emoji is drawn
// again in a layer above the editor, outside the filter, and the filtered one
// is hidden with a highlight (`::highlight(fam-emoji)`). Neither touches the
// editor's HTML, so what is saved and sent, and Undo, are as before.

const PIC = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}️)\p{Emoji_Modifier}?`;
// Flags, keycaps, and pictographs with their skin tones and ZWJ joins. A
// pictograph that shows as text (© or ™ without U+FE0F) is left alone: it is
// a letter, and the filter should turn it light like the rest of the text.
const EMOJI = new RegExp(
  String.raw`\p{Regional_Indicator}{2}|[#*0-9]️⃣|${PIC}(?:‍(?:${PIC}|\p{Extended_Pictographic}))*️?`,
  "gu",
);

/** Where emoji are in `text`, as [start, end) offsets. */
export function findEmoji(text: string): [number, number][] {
  return [...text.matchAll(EMOJI)].map((m) => [m.index, m.index + m[0].length]);
}

// One highlight for the page; each editor adds and removes its own ranges.
let shared: Highlight | null = null;
function highlight(): Highlight | null {
  if (!shared && typeof Highlight !== "undefined" && CSS.highlights) {
    shared = new Highlight();
    CSS.highlights.set("fam-emoji", shared);
  }
  return shared;
}

/** Keeps `layer` showing the emoji in `editor` in their own colours. Returns a cleanup. */
export function emojiLayer(editor: HTMLElement, layer: HTMLElement): () => void {
  let ranges: Range[] = [];
  let frame = 0;

  const draw = () => {
    frame = 0;
    const hl = highlight();
    for (const r of ranges) hl?.delete(r);
    ranges = [];
    const spans: HTMLElement[] = [];
    // The layer covers the editor's visible area, scrollbars excluded.
    layer.style.left = `${editor.offsetLeft + editor.clientLeft}px`;
    layer.style.top = `${editor.offsetTop + editor.clientTop}px`;
    layer.style.width = `${editor.clientWidth}px`;
    layer.style.height = `${editor.clientHeight}px`;
    const base = layer.getBoundingClientRect();
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const found = findEmoji(n.data);
      if (!found.length || !n.parentElement) continue;
      const cs = getComputedStyle(n.parentElement);
      for (const [start, end] of found) {
        const r = document.createRange();
        r.setStart(n, start);
        r.setEnd(n, end);
        ranges.push(r);
        const box = r.getBoundingClientRect();
        if (!box.width || box.bottom < base.top || box.top > base.bottom) continue;
        const s = document.createElement("span");
        s.textContent = n.data.slice(start, end);
        s.style.cssText = `left:${box.left - base.left}px;top:${box.top - base.top}px;font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight};font-style:${cs.fontStyle}`;
        spans.push(s);
      }
    }
    for (const r of ranges) hl?.add(r);
    layer.replaceChildren(...spans);
  };
  const later = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  const mutations = new MutationObserver(later);
  mutations.observe(editor, { childList: true, characterData: true, subtree: true, attributes: true });
  const sizes = new ResizeObserver(later);
  sizes.observe(editor);
  editor.addEventListener("scroll", later);
  // A picture finishing loading moves the text after it.
  editor.addEventListener("load", later, true);
  later();

  return () => {
    mutations.disconnect();
    sizes.disconnect();
    editor.removeEventListener("scroll", later);
    editor.removeEventListener("load", later, true);
    if (frame) cancelAnimationFrame(frame);
    for (const r of ranges) shared?.delete(r);
  };
}
