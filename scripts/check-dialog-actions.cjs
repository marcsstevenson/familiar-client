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
      contentType: "text/html", body: '<!doctype html><body><aside class="day-panel"></aside></body>',
    }));
    await page.goto(origin + "/test");
    await page.evaluate(async () => {
      const { mockWindows, mockIPC } = await import("/node_modules/@tauri-apps/api/mocks.js");
      mockWindows("main");
      const detail = {
        event: { id: 1, subject: "Planning", account: "work", calendar: "Calendar", calendar_id: 1,
          organizer: "organiser@example.com", start: "2026-12-14T08:55", end: "2026-12-14T09:00" },
        attendees: [], can_edit: true, is_organizer: true, reminder_minutes: 0, display_zone: "Pacific/Auckland",
      };
      window.writes = [];
      mockIPC((cmd, args) => {
        if (cmd !== "run") return;
        if (args.name === "cal.show") return detail;
        if (args.name === "cal.calendars") return { calendars: [{ account: "work", id: 2, name: "Other", can_edit: true }] };
        window.writes.push(args.name);
        return { ops: [] };
      }, { shouldMockEvents: true });
      const { EventDetails } = await import("/src/calendar/EventDetails.tsx");
      const { render } = await import("/node_modules/.vite/deps/solid-js_web.js");
      await import("/src/calendar/day-panel.css");
      await import("/src/calendar/calendar.css");
      await import("/src/styles/tokens.css");
      await import("/src/styles/app.css");
      window.openDetails = overrides => {
        Object.assign(detail, overrides);
        const dispose = render(() => EventDetails({ id: 1, revision: 0, onClose: () => dispose(),
          onChanged() {}, onOpenDetails() {} }), document.querySelector("aside"));
      };
      window.openDetails({});
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const actions = page.locator(".dialog-actions");
    await button("Edit event").waitFor();
    for (const theme of ["dark", "light"]) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      for (const width of [960, 360]) {
        await page.setViewportSize({ width, height: 640 });
        assert.ok(await page.locator("dialog").evaluate(el => el.scrollWidth <= el.clientWidth));
        const rects = await actions.locator("button").evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect()));
        assert.equal(rects.length, 3);
        if (width === 960) {
          assert.ok(rects.every(r => Math.abs(r.top - rects[0].top) < 1));
          assert.ok(rects[1].left - rects[0].right > rects[2].left - rects[1].right);
        } else {
          assert.ok(rects[0].bottom < rects[1].top);
          assert.ok(Math.abs(rects[1].top - rects[2].top) < 1);
        }
        assert.equal(await actions.locator("svg[aria-hidden=true]").count(), 3);
      }
    }
    await button("Delete event").click();
    await button("Confirm delete").waitFor();
    await button("Keep event").click();
    await button("Move to calendar").click();
    await button("Back").click();
    await button("Edit event").click();
    assert.ok(await button("Save changes").isDisabled());
    await button("Back").click();
    await button("Close").click();
    assert.deepEqual(await page.evaluate(() => window.writes), []);

    await page.evaluate(() => window.openDetails({ is_organizer: false, attendees: [{ addr: "guest@example.com" }] }));
    await button("Edit reminder").waitFor();
    assert.equal(await button("Delete event").count(), 0);
    await button("Accept").click();
    assert.deepEqual(await page.evaluate(() => window.writes), ["cal.rsvp"]);
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
    await page.evaluate(() => window.openDetails({ can_edit: false }));
    await page.getByText(/Read-only/).waitFor();
    assert.equal(await actions.count(), 0);
    await button("Close").click();
    console.log("Dialog actions passed");
  } finally {
    await browser.close();
  }
})();
