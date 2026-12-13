// SPDX-License-Identifier: MIT OR Apache-2.0
// Run against the UI's Vite dev server, with playwright installed.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const origin = process.argv[2] || "http://localhost:5173";

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    await page.route(origin + "/test", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto(origin + "/test");
    await page.evaluate(async () => {
      const { mockWindows, mockIPC } = await import("/node_modules/@tauri-apps/api/mocks.js");
      mockWindows("main");
      window.saved = [];
      mockIPC((cmd, args) => {
        if (cmd === "run" && args.name === "cal.add") window.saved.push(args.input);
      }, { shouldMockEvents: true });
      const { NewEvent } = await import("/src/calendar/NewEvent.tsx");
      const { render } = await import("/node_modules/.vite/deps/solid-js_web.js");
      const calendars = [{ id: 1, account: "test", name: "Calendar", is_default: true }];
      render(() => NewEvent({ calendars, date: "2026-12-15", time: "07:00", zone: "Pacific/Auckland",
        onSaved() {}, onClose() {} }), document.body);
    });
    await page.getByLabel("Subject").fill("Organise Invoice");
    const reminder = page.getByRole("combobox", { name: "Reminder" });
    const save = page.getByRole("button", { name: "Save" });
    async function check(expected) {
      await save.click();
      const saved = await page.evaluate(() => window.saved.shift());
      assert.equal(saved.reminder, expected.reminder);
      assert.equal(saved.no_reminder, expected.no_reminder);
      return saved;
    }
    assert.equal(await reminder.inputValue(), "default");
    await check({});
    await reminder.selectOption("off");
    await check({ no_reminder: true });
    await reminder.selectOption("0");
    await check({ reminder: 0 });
    await reminder.selectOption("30");
    await check({ reminder: 30 });
    await reminder.selectOption("custom");
    const minutes = page.getByRole("spinbutton", { name: "minutes before" });
    for (const value of ["", "-1", "1.5"]) {
      await minutes.fill(value);
      assert.ok(await save.isDisabled());
    }
    await minutes.fill("75");
    await page.getByLabel("All day").check();
    await page.getByRole("button", { name: "change" }).click();
    await page.getByRole("combobox", { name: "Repeat" }).selectOption("daily");
    const saved = await check({ reminder: 75 });
    assert.equal(saved.all_day, true);
    assert.equal(saved.repeat, "daily");
    await reminder.selectOption("default");
    await check({});
    console.log("Event reminders passed");
  } finally {
    await browser.close();
  }
})();
