// SPDX-License-Identifier: MIT OR Apache-2.0
// Run after npm run build in crates/gui/ui. Uses the production entry point
// and mocked Tauri IPC, without a server or a user's calendar.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 510, height: 300 } });
    page.setDefaultTimeout(5000);
    page.on("pageerror", console.error);
    const ui = path.resolve(__dirname, "../crates/gui/ui");
    await page.route("https://ui.test/**", route => {
      const file = new URL(route.request().url()).pathname.slice(1);
      return route.fulfill({ path: path.join(ui, "dist", file || "index.html") });
    });
    await page.clock.install();
    await page.addInitScript(() => {
      const now = Math.floor(Date.now() / 1000);
      const item = { key: "a", event: 1, start: now, since: now, subject: "Team check-in",
        calendar: "Work · Calendar", location: "Meeting room 2", all_day: false };
      window.due = [item];
      window.answers = [];
      window.__TAURI_INTERNALS__ = {
        transformCallback: fn => fn,
        invoke: async (cmd, args) => {
          if (cmd === "plugin:event|listen" && args.event === "reminders_changed") window.refresh = args.handler;
          if (cmd === "ui_info") return { theme: "light", desktop: {} };
          if (cmd === "plugin:window|get_all_windows") return location.search ? ["main", "reminders"] : ["reminders"];
          if (cmd === "current_reminders") return structuredClone(window.due);
          if (cmd === "answer_reminder") {
            window.answers.push(args);
            window.due = window.due.filter(a => a.key !== args.key);
          }
          if (cmd === "run" && args.name === "cal.show") return {
            event: { ...item, start: "2026-12-14T08:55:00+13:00", end: "2026-12-14T09:00:00+13:00" },
            attendees: [], reminder_minutes: 0, display_zone: "Pacific/Auckland", from_mail: 42,
          };
        },
      };
    });
    await page.goto("https://ui.test/#reminders");
    await page.getByText("Team check-in").waitFor();
    assert.equal(await page.locator("main").getAttribute("data-level"), "1");
    await page.clock.fastForward(31000);
    await page.locator('[data-level="2"]').waitFor();
    await page.clock.fastForward(30000);
    await page.locator('[data-level="3"]').waitFor();
    const button = name => page.getByRole("button", { name, exact: true }).first();
    await button("Open event").click();
    await page.getByText("Reminder · At the start").waitFor();
    assert.equal(await button("Open source email").count(), 0);
    await button("Close").click();
    await page.getByLabel("Snooze duration").selectOption("10");
    await page.evaluate(() => {
      window.due.push({ ...window.due[0], key: "b", event: 2, subject: "Second meeting" });
      window.refresh();
    });
    await page.getByText("Second meeting").waitFor();
    await button("Snooze").click();
    await page.getByText("Team check-in").waitFor({ state: "detached" });
    await button("Dismiss").click();
    assert.deepEqual(await page.evaluate(() => window.answers), [
      { key: "a", minutes: 10 }, { key: "b", minutes: null },
    ]);
    await page.goto("https://ui.test/?inbox#reminders");
    await button("Open event").click();
    await button("Open source email").waitFor();
    console.log("Reminder window checks passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
