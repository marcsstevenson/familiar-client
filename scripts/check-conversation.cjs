// SPDX-License-Identifier: MIT OR Apache-2.0
// Run after the UI production build, with Playwright installed.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const ui = path.resolve(__dirname, "../crates/gui/ui");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const html = await fs.readFile(path.join(ui, "dist/index.html"), "utf8");
    const script = html.match(/<script[^>]*src="([^"]+)"/)[1];
    await page.route("http://familiar.test/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
      const file = pathname === "/mocks.js" ? "node_modules/@tauri-apps/api/mocks.js" : "dist" + pathname;
      await route.fulfill({ path: path.join(ui, file) });
    });
    await page.goto("http://familiar.test/#reader=2");
    await page.evaluate(async script => {
      const { mockIPC, mockWindows } = await import("/mocks.js");
      mockWindows("reader-2");
      const message = (id, folder, from_me) => ({
        id, folder, from_me, from: { name: from_me ? "Sender" : "Recipient", addr: "example@example.org" },
        received_at: "2026-01-01T00:0" + id + ":00Z", copies: [], is_read: true,
        preview: "Preview " + id, subject: "Weekend", account: "test", to: [], cc: [],
      });
      const inbox = message(2, "Inbox", false);
      // The list selection can point to a different copy from the one in the thread.
      const messages = [message(1, "Sent Items", true), { ...inbox, id: 20, copies: [2] }];
      window.bodyRequests = [];
      window.appendReply = async () => {
        messages.push(message(3, "Sent Items", true), { ...message(4, "Junk", false), in_trash: true });
        await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "store_changed" });
      };
      mockIPC((cmd, args) => {
        if (cmd === "ui_info") return { platform: "macos", theme: "light", spam_accounts: [] };
        if (cmd === "reading_open") return { message: inbox, html: "<p>Inbox message</p>" };
        if (cmd === "run" && args.name === "mail.events") return [];
        if (cmd === "run" && args.name === "mail.thread") return { messages: structuredClone(messages) };
        if (cmd === "run" && args.name === "mail.fetch") {
          window.bodyRequests.push(args.input);
          return { body: "Full reply, including text beyond the preview.", is_read: true };
        }
      }, { shouldMockEvents: true });
      await import(script);
    }, script);
    const conversation = page.getByRole("region", { name: "Conversation", exact: true });
    await conversation.getByText("2 messages").waitFor();
    await page.evaluate(() => window.appendReply());
    await conversation.getByText("3 messages").waitFor();
    assert.deepEqual(await conversation.locator("li strong").allTextContents(), ["You", "Recipient", "You"]);
    assert.equal(await conversation.locator('[aria-current="true"]').count(), 1);
    assert.deepEqual(await page.evaluate(() => window.bodyRequests), []);
    await conversation.getByRole("button", { name: /Preview 3/ }).click();
    await conversation.getByText("Full reply, including text beyond the preview.").waitFor();
    assert.deepEqual(await page.evaluate(() => window.bodyRequests), [{ message: 3, format: "text" }]);
    await page.frameLocator("iframe").getByText("Inbox message").waitFor();
    assert.deepEqual(errors, []);
    console.log("Inbox selection, cross-folder replies, copy handling and live refresh passed.");
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
