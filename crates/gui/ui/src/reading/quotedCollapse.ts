// In a conversation, each earlier message has its own card, so the copy of
// it quoted under a reply is hidden behind a "…" button, as in Outlook.

const CSS = `
html:not([data-fam-quoted="shown"]) [data-fam-quoted]{display:none!important}
.fam-quoted-toggle{display:inline-flex;align-items:center;justify-content:center;width:34px;height:16px;margin:10px 0 4px;padding:0;
border:1px solid rgba(128,128,128,.45);border-radius:4px;background:rgba(128,128,128,.16);color:inherit;cursor:pointer;
font:700 14px/1 system-ui,sans-serif;letter-spacing:1px}
.fam-quoted-toggle:hover{background:rgba(128,128,128,.32)}
.fam-quoted-toggle:focus-visible{outline:2px solid Highlight;outline-offset:1px}
.fam-quoted-toggle span{position:relative;top:-4px}
`;

/** Quotes that sit in an element of their own: only that element is hidden,
 * so a reply typed underneath stays. */
const CONTAINERS = ".gmail_quote_container, .gmail_quote, .yahoo_quoted, .moz-cite-prefix, blockquote[type=cite]";

const hasContent = (n: Node) =>
  n.nodeType === Node.TEXT_NODE
    ? !!n.nodeValue?.trim()
    : n.nodeType === Node.ELEMENT_NODE && !(n as Element).matches("style,script")
      && (!!n.textContent?.trim() || !!(n as Element).querySelector("img") || (n as Element).tagName === "IMG");

/** The nodes of the quoted history, when the message has text of its own above it. */
function quotedNodes(doc: Document): Node[] {
  // Outlook prints a From/Sent/To/Subject header (marked by addQuotedActions).
  const header = doc.querySelector(".fam-quoted-from");
  const container = doc.querySelector(CONTAINERS);
  const first = header && container
    ? (header.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING ? header : container)
    : header ?? container;
  if (!first) return [];
  const nodes: Node[] = [];
  let start: Node = first;
  if (first === container) {
    nodes.push(first);
    // Thunderbird's "On … wrote:" line comes before its quote.
    const next = first.nextElementSibling;
    if (first.matches(".moz-cite-prefix") && next?.matches("blockquote")) nodes.push(next);
  } else {
    // Up to the outermost element that the header starts, such as the rule
    // Outlook draws above it.
    while (start.parentNode && start.parentNode !== doc.body) {
      let before = start.previousSibling;
      while (before && !hasContent(before)) before = before.previousSibling;
      if (before) break;
      start = start.parentNode;
    }
    // Everything from there to the end of the message.
    nodes.push(start);
    for (let n: Node = start; n !== doc.body && n.parentNode; n = n.parentNode) {
      for (let s = n.nextSibling; s; s = s.nextSibling) nodes.push(s);
    }
  }
  // A rule or blank lines just above belong to the quote.
  for (let p = start.previousSibling; p && (!hasContent(p) || (p as Element).tagName === "HR"); p = p.previousSibling) {
    if (p.nodeType === Node.ELEMENT_NODE) nodes.push(p);
  }
  // A message that is only a quote (a forward) stays as it is.
  const above = doc.createRange();
  above.setStart(doc.body, 0);
  above.setEndBefore(start);
  const own = above.cloneContents();
  for (const el of own.querySelectorAll("style,script,hr")) el.remove();
  if (!own.textContent?.trim() && !own.querySelector("img")) return [];
  return nodes;
}

/** Hides the quoted history behind a "…" button. Safe to call again. */
export function collapseQuoted(doc: Document): void {
  if (!doc.body || doc.querySelector(".fam-quoted-toggle")) return;
  const nodes = quotedNodes(doc);
  const first = nodes[0];
  if (!first?.parentNode) return;
  const style = doc.createElement("style");
  style.textContent = CSS;
  doc.head.append(style);
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "fam-quoted-toggle";
  const label = (shown: boolean) => {
    button.setAttribute("aria-expanded", String(shown));
    button.title = shown ? "Hide earlier messages" : "Show earlier messages";
    button.setAttribute("aria-label", button.title);
  };
  const dots = doc.createElement("span");
  dots.textContent = "…";
  dots.setAttribute("aria-hidden", "true");
  button.append(dots);
  label(false);
  button.addEventListener("click", () => {
    const shown = doc.documentElement.dataset.famQuoted !== "shown";
    if (shown) doc.documentElement.dataset.famQuoted = "shown";
    else delete doc.documentElement.dataset.famQuoted;
    label(shown);
  });
  // Above the rule, when the quote starts with one.
  let top = first;
  for (const n of nodes) {
    if (n.compareDocumentPosition(top) & Node.DOCUMENT_POSITION_FOLLOWING) top = n;
  }
  const holder = doc.createElement("div");
  holder.append(button);
  top.parentNode!.insertBefore(holder, top);
  for (const n of nodes) {
    if (n.nodeType === Node.ELEMENT_NODE) (n as HTMLElement).dataset.famQuoted = "";
    else if (n.nodeType === Node.TEXT_NODE && n.nodeValue?.trim()) {
      const span = doc.createElement("span");
      span.dataset.famQuoted = "";
      n.parentNode!.insertBefore(span, n);
      span.append(n);
    }
  }
}
