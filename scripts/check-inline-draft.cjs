// SPDX-License-Identifier: MIT OR Apache-2.0
// Run against the UI's Vite dev server (npm run dev), with playwright
// installed. Pass a folder as the second argument to save screenshots there.
//
// A draft selected in the list opens for editing in the reading pane; what is
// typed is saved when the selection moves on; a draft that a compose window
// has open stays read-only.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");
const origin = process.argv[2] || "http://localhost:5173";
const shots = process.argv[3];

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: shots ? 2 : 1 });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route(origin + "/test", route => route.fulfill({ contentType: "text/html", body: '<div id="root" style="position:fixed;inset:0;display:grid"></div>' }));
    await page.goto(origin + "/test");
    await page.evaluate(async () => {
      const { mockIPC, mockWindows } = await import("/node_modules/@tauri-apps/api/mocks.js");
      mockWindows("main");
      await import("/src/styles/tokens.css");
      await import("/src/styles/app.css");
      const message = (id, is_draft) => ({
        id, account: "home", remote_id: "r" + id, subject: is_draft ? "Draft " + id : "Hello", from: { name: "Me", addr: "me@example.org" },
        to: [{ name: "", addr: "to@example.org" }], cc: [], is_read: true, is_draft, has_attachments: false,
        body: "<p>Body " + id + "</p>", body_type: "html", received_at: "2026-01-01T00:00:00Z", copies: [], folder: is_draft ? "Drafts" : "Inbox",
        preview: "", from_me: true,
      });
      window.calls = [];
      mockIPC((cmd, args) => {
        if (cmd === "compose_info") return { identities: [{ key: "home", email: "me@example.org", aliases: [], provider: "microsoft", display_name: "Me", signature_new: null, signature_reply: null }], send_delay_seconds: 10, config_error: null };
        if (cmd === "open_compose") window.calls.push(["open_compose", args.spec]);
        if (cmd === "reading_open") return { message: message(args.message, false), html: "<!doctype html><html><head></head><body>Read view</body></html>", blocked_images: 0, images_shown: false, sender_trusted: false, inline_pending: false };
        if (cmd !== "run") return;
        window.calls.push([args.name, args.input]);
        if (args.name === "mail.fetch") return message(args.input.message, true);
        if (args.name === "mail.thread") return { messages: [message(args.message ?? args.input.message, true)] };
        if (args.name === "api") return {};
        if (args.name === "mail.events") return [];
        if (args.name.startsWith("draft.")) return { ops: [] };
      }, { shouldMockEvents: true });
      const { render } = await import("/node_modules/.vite/deps/solid-js_web.js").catch(() => import("solid-js/web"));
      window.state = await import("/src/state.ts");
      const { ReadingPane } = await import("/src/reading/ReadingPane.tsx");
      window.select = (id, is_draft) => {
        state.setSelectedRow({ id, account: "home", is_read: true, is_flagged: false, is_draft, ids: [id] });
        state.setSelectedMessage(id);
      };
      const root = document.getElementById("root");
      root.className = "pane-reading-host";
      render(() => ReadingPane({}), root);
      select(7, true);
    });
    const subject = page.locator("#compose-subject");
    await page.waitForFunction(() => document.querySelector("#compose-subject")?.value === "Draft 7");
    await page.getByText("Body 7").waitFor();
    // Opening doesn't take the focus from the list.
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    if (shots) await page.screenshot({ path: path.join(shots, "inline-draft.png") });

    // Typed changes are saved when another message is selected.
    await subject.fill("Draft 7 edited");
    await page.evaluate(() => select(8, false));
    await page.locator("iframe").first().waitFor({ state: "attached" });
    const update = await page.evaluate(() => window.calls.find(c => c[0] === "draft.update"));
    assert.deepEqual(update?.[1], { draft: 7, subject: "Draft 7 edited", attach: [], remove_attachment: [] });

    // Pop out: saved first, then shown read-only with a note.
    await page.evaluate(() => select(7, true));
    await page.waitForFunction(() => document.querySelector("#compose-subject")?.value === "Draft 7");
    await subject.fill("Popped");
    await page.getByRole("button", { name: "Pop out" }).click();
    await page.getByText("This draft is open in a window of its own.").waitFor();
    const calls = await page.evaluate(() => window.calls.filter(c => c[0] === "draft.update" || c[0] === "open_compose").slice(1));
    assert.deepEqual(calls, [["draft.update", { draft: 7, subject: "Popped", attach: [], remove_attachment: [] }], ["open_compose", { kind: "draft", draft: 7 }]]);
    assert.equal(await subject.count(), 0);
    // Focus back in this window: editable here again.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => document.querySelector("#compose-subject"));
    assert.deepEqual(errors, []);
    console.log("Inline draft editing, save on leave and pop out passed.");
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
