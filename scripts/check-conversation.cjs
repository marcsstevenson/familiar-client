// SPDX-License-Identifier: MIT OR Apache-2.0
// Run after the UI production build, with Playwright installed. Pass a
// folder as the first argument to save screenshots there.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const ui = path.resolve(__dirname, "../crates/gui/ui");
const shots = process.argv[2];

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: shots ? 2 : 1 });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const html = await fs.readFile(path.join(ui, "dist/index.html"), "utf8");
    const script = html.match(/<script[^>]*src="([^"]+)"/)[1];
    const styles = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(m => m[1]);
    await page.route("http://familiar.test/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/") {
        const links = styles.map(href => `<link rel="stylesheet" href="${href}">`).join("");
        return route.fulfill({ contentType: "text/html", body: `<!doctype html>${links}<div id="root"></div>` });
      }
      const file = pathname === "/mocks.js" ? "node_modules/@tauri-apps/api/mocks.js" : "dist" + pathname;
      await route.fulfill({ path: path.join(ui, file) });
    });
    await page.goto("http://familiar.test/#reader=2");
    await page.evaluate(async ({ script, theme }) => {
      const { mockIPC, mockWindows } = await import("/mocks.js");
      mockWindows("reader-2");
      const message = (id, folder, from_me, subject = "RE: Weekend") => ({
        id, folder, from_me, from: { name: from_me ? "Me" : "Recipient", addr: from_me ? "me@example.org" : "them@example.org" },
        received_at: "2026-01-01T00:0" + id + ":00Z", copies: [], is_read: true, is_draft: false, has_attachments: false,
        preview: "Preview " + id, subject, account: "test", to: [{ name: "", addr: "to@example.org" }], cc: [],
      });
      const quote = (who, text) => `<hr><p><b>From:</b> ${who} &lt;x@example.org&gt;<br><b>Sent:</b> Thursday<br>` +
        `<b>To:</b> to@example.org<br><b>Subject:</b> Weekend</p><p>${text}</p>`;
      const bodies = {
        1: "<p>First message</p>",
        2: "<p>Inbox message</p>" + quote("Me", "Quoted first message"),
        3: '<p>Gmail reply</p><div class="gmail_quote"><div class="gmail_attr">On Thursday Recipient wrote:</div>' +
          "<blockquote>Quoted inbox message</blockquote></div><p>Text under the quote</p>",
        5: quote("Someone", "Forwarded text only"),
      };
      const inbox = message(2, "Inbox", false);
      // The list selection can point to a different copy from the one in the thread.
      const messages = [message(1, "Sent Items", true, "Weekend"), { ...inbox, id: 20, copies: [2] }];
      const all = id => [...messages, inbox, message(5, "Inbox", false)].find(m => m.id === id);
      window.opened = [];
      window.composed = [];
      window.marked = [];
      window.appendReply = async () => {
        messages.push({ ...message(3, "Sent Items", true), is_read: false }, { ...message(4, "Junk", false), in_trash: true },
          message(5, "Inbox", false));
        await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "store_changed" });
      };
      mockIPC((cmd, args) => {
        if (cmd === "ui_info") return { platform: "macos", theme, spam_accounts: [] };
        if (cmd === "reading_open") {
          window.opened.push(args.message);
          return { message: all(args.message), html: `<!doctype html><html><head></head><body>${bodies[args.message]}</body></html>`,
            blocked_images: 0, images_shown: false, sender_trusted: false, inline_pending: false };
        }
        if (cmd === "open_compose") window.composed.push(args.spec);
        if (cmd === "run" && args.name === "mail.read") window.marked.push(...args.input.messages);
        if (cmd === "run" && args.name === "mail.events") return [];
        if (cmd === "run" && args.name === "mail.thread") return { messages: structuredClone(messages) };
      }, { shouldMockEvents: true });
      await import(script);
    }, { script, theme: process.env.THEME || "light" });
    const cards = page.getByRole("article");
    const body = n => cards.nth(n).frameLocator("iframe");
    await cards.nth(1).waitFor();
    await page.getByText("2 messages").waitFor();
    // The selected copy keeps its own ID; the conversation's subject shows once.
    assert.deepEqual(await page.evaluate(() => [...window.opened].sort()), [1, 2]);
    assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
    await page.getByRole("heading", { name: /^Weekend/ }).waitFor();
    await body(0).getByText("First message").waitFor();
    await body(1).getByText("Inbox message").waitFor();
    // The quoted history is behind "…".
    const quoted = body(1).getByText("Quoted first message");
    assert.equal(await quoted.isVisible(), false);
    const short = (await cards.nth(1).locator("iframe").boundingBox()).height;
    await body(1).getByRole("button", { name: "Show earlier messages" }).click();
    await quoted.waitFor();
    await page.waitForFunction(h => document.querySelectorAll("article iframe")[1].getBoundingClientRect().height > h + 40, short);
    await body(1).getByRole("button", { name: "Hide earlier messages" }).click();
    await page.waitForFunction(h => Math.abs(document.querySelectorAll("article iframe")[1].getBoundingClientRect().height - h) < 2, short);
    if (shots) await page.screenshot({ path: path.join(shots, "conversation.png") });

    await page.evaluate(() => window.appendReply());
    await page.getByText("4 messages").waitFor();
    assert.equal(await cards.count(), 4);
    // The cards already open are kept; the unread reply is marked read.
    assert.deepEqual(await page.evaluate(() => [...window.opened].sort()), [1, 2, 3, 5]);
    await body(2).getByText("Gmail reply").waitFor();
    assert.deepEqual(await page.evaluate(() => window.marked), [3]);
    // A quote in its own element hides alone; a message that is only a quote stays.
    assert.equal(await body(2).getByText("Quoted inbox message").isVisible(), false);
    assert.equal(await body(2).getByText("Text under the quote").isVisible(), true);
    await body(3).getByText("Forwarded text only").waitFor();
    assert.equal(await body(3).getByRole("button", { name: "Show earlier messages" }).count(), 0);
    // Each card answers its own message; the buttons below answer the newest.
    await cards.nth(0).getByRole("button", { name: "Reply", exact: true }).click();
    await page.getByRole("group", { name: "Answer the newest message" }).getByRole("button", { name: "Forward" }).click();
    assert.deepEqual(await page.evaluate(() => window.composed), [{ kind: "reply", message: 1 }, { kind: "forward", message: 5 }]);
    if (shots) await page.screenshot({ path: path.join(shots, "conversation-4.png"), fullPage: false });
    assert.deepEqual(errors, []);
    console.log("Stacked cards, collapsed quotes, copy handling, per-message actions and live refresh passed.");
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
