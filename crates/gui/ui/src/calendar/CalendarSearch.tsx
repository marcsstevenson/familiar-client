import { For, Match, Switch, createEffect, createMemo, createResource, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import type { CalEvent } from "../../../../../bindings/commands";
import { run } from "../api";
import { calendarEnabled, calendarMuted } from "./preferences";
import { dateWords, type Calendar } from "./proposals";

export function CalendarSearch(props: {
  calendars: Calendar[]; zone: string; revision: number;
  card: (event: CalEvent, prefix: string) => JSX.Element; errorText: (error: unknown) => string;
}) {
  const [text, setText] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [from, setFrom] = createSignal("");
  const [to, setTo] = createSignal("");
  const [attachments, setAttachments] = createSignal(false);
  const [linked, setLinked] = createSignal(false);
  const [overrides, setOverrides] = createSignal<Record<number, boolean>>({});
  const checked = (c: Calendar) => overrides()[c.id] ?? (calendarEnabled(c) && !calendarMuted(c));
  const selected = createMemo(() => props.calendars.filter(checked).map(c => c.id));
  const invalid = () => from() && to() && from() > to();
  const [limit, setLimit] = createSignal(100);
  let input!: HTMLInputElement;
  let filters!: HTMLDetailsElement;
  let summary!: HTMLElement;
  onMount(() => {
    input.focus();
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !filters.contains(e.target)) filters.open = false;
    };
    document.addEventListener("pointerdown", outside);
    onCleanup(() => document.removeEventListener("pointerdown", outside));
  });
  createEffect(() => {
    const value = text().trim();
    const timer = setTimeout(() => setQuery(value), 180);
    onCleanup(() => clearTimeout(timer));
  });
  const request = createMemo(() => invalid() || !selected().length ? false : {
    query: query(), calendars: selected(), from: from() || undefined, to: to() || undefined,
    attachments: attachments(), linked_email: linked(), tz: props.zone,
  });
  const [matches] = createResource(() => {
    const input = request();
    return input && { input, revision: props.revision };
  }, async ({ input }) => ({ input, events: await run("cal.search", input) }));
  createEffect(() => { request(); setLimit(100); });
  const events = () => matches.error || matches()?.input !== request() ? undefined : matches()?.events;
  return <section class="calendar-search" aria-label="Search synced events">
    <div class="calendar-search-bar">
      <input ref={input} type="search" aria-label="Search calendar events" placeholder="Search calendar events"
        onInput={e => setText(e.currentTarget.value)} />
      <details ref={filters} onKeyDown={e => {
        if (e.key === "Escape" && filters.open) { e.preventDefault(); filters.open = false; summary.focus(); }
      }} onFocusOut={e => {
        if (e.relatedTarget instanceof Node && !filters.contains(e.relatedTarget)) filters.open = false;
      }}>
        <summary ref={summary}>Filters</summary>
        <div class="calendar-search-filters">
          <fieldset><legend>Selected calendars</legend>
            <For each={props.calendars}>{c => <label><input type="checkbox" checked={checked(c)}
              onChange={e => setOverrides({ ...overrides(), [c.id]: e.currentTarget.checked })} />
              <span>{c.name} <small>· {c.account}</small></span></label>}</For>
          </fieldset>
          <label><input type="checkbox" checked={attachments()} onChange={e => setAttachments(e.currentTarget.checked)} /> Attachments</label>
          <label><input type="checkbox" checked={linked()} onChange={e => setLinked(e.currentTarget.checked)} /> Linked email</label>
          <label class="calendar-search-date">From<input type="date" value={from()} max={to() || undefined} onInput={e => setFrom(e.currentTarget.value)} /></label>
          <label class="calendar-search-date">To<input type="date" value={to()} min={from() || undefined} onInput={e => setTo(e.currentTarget.value)} /></label>
        </div>
      </details>
    </div>
    <Switch>
      <Match when={invalid()}><p role="alert">From must be on or before To.</p></Match>
      <Match when={!selected().length}><p>Select a calendar in Filters to search its events.</p></Match>
      <Match when={matches.error}><p role="alert">{props.errorText(matches.error)}</p></Match>
      <Match when={events()}>{rows => <>
        <p role="status">{rows().length === 0 ? "No matching events." : rows().length + (rows().length === 1 ? " matching event" : " matching events")}</p>
        <div class="calendar-search-results">
          <For each={rows().slice(0, limit())}>{e => props.card(e, dateWords(e.start.slice(0, 10)) + " · " + (e.all_day ? "All day" : e.start.slice(11, 16)))}</For>
          {limit() < rows().length && <button onClick={() => setLimit(n => n + 100)}>Show more events</button>}
        </div>
      </>}</Match>
      <Match when={true}><p role="status">Searching…</p></Match>
    </Switch>
  </section>;
}
