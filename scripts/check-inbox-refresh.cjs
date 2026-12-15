// SPDX-License-Identifier: MIT OR Apache-2.0
// Run against the UI's Vite dev server with Playwright installed.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const origin = process.argv[2] || "http://localhost:5173";

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    await page.route(origin + "/test", route => route.fulfill({
      contentType: "text/html", body: '<!doctype html><footer class="statusbar"></footer>',
    }));
    await page.goto(origin + "/test");
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await page.evaluate(async () => {
      const { mockWindows, mockIPC } = await import("/node_modules/@tauri-apps/api/mocks.js");
      mockWindows("main");
      window.checks = 0;
      window.accounts = [];
      mockIPC((cmd, args) => {
        if (cmd === "run" && args.name === "sync.status")
          return { daemon: { running: true }, accounts: window.accounts };
        if (cmd === "check_inbox") {
          window.checks++;
          if (window.fail) throw new Error("Disconnected");
        }
      }, { shouldMockEvents: true });
      await import("/src/styles/tokens.css");
      await import("/src/styles/app.css");
      const { SyncStatus } = await import("/src/SyncStatus.tsx");
      const { render } = await import("/node_modules/.vite/deps/solid-js_web.js");
      window.dispose = render(() => SyncStatus({ daemon: { state: "running" } }), document.querySelector("footer"));
    });
    const refresh = page.getByRole("button", { name: /check for new mail/i });
    const count = () => page.evaluate(() => window.checks);
    assert.ok(await refresh.isDisabled());
    await page.evaluate(() => { window.accounts = [{ account: "test", first_sync_done: true, phase: "idle", errors: [] }]; });
    await page.clock.runFor(10_000);
    await refresh.click();
    assert.equal(await count(), 1);
    assert.equal(await refresh.getAttribute("aria-pressed"), "true");
    await page.clock.runFor(2000);
    assert.equal(await count(), 2);
    await refresh.press("Space");
    await page.clock.runFor(4000);
    assert.equal(await count(), 2);
    await refresh.click();
    await page.clock.runFor(122_000);
    assert.equal(await count(), 62);
    assert.equal(await refresh.getAttribute("aria-pressed"), "false");
    await page.evaluate(() => { window.fail = true; });
    await refresh.click();
    await page.clock.runFor(4000);
    assert.equal(await count(), 63);
    assert.equal(await refresh.getAttribute("aria-pressed"), "false");
    await page.evaluate(() => { window.fail = false; });
    await refresh.click();
    await page.evaluate(() => window.dispose());
    await page.clock.runFor(4000);
    assert.equal(await count(), 64);
    console.log("Inbox refresh passed");
  } finally {
    await browser.close();
  }
})();
