import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { render } from "solid-js/web";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Window } from "@tauri-apps/api/window";
import { followWindowIcon } from "../icon";
import { initPreferences } from "../preferences";
import { initTheme } from "../theme";
import { EventDetails } from "./EventDetails";
import "../styles/tokens.css";
import "../styles/app.css";
import "./calendar.css";
import "./day-panel.css";
import "./reminders.css";

type Alert = {
  key: string; event: number; subject: string; location: string; calendar: string;
  start: number; all_day: boolean; since: number;
};

function when(a: Alert, now: number) {
  const start = new Date(a.start * 1000);
  const date = start.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  if (a.all_day) return date + " · All day";
  const time = start.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const minutes = Math.ceil((a.start - now) / 60);
  const relative = minutes > 0 ? "In " + minutes + " min" : minutes === 0 ? "Starting now" : -minutes + " min ago";
  return date + " · " + time + " · " + relative;
}

function ReminderWindow() {
  const [alerts, setAlerts] = createStore<Alert[]>([]);
  const clock = () => Math.floor(Date.now() / 1000);
  const [now, setNow] = createSignal(clock());
  const [opened, setOpened] = createSignal<number>();
  const [error, setError] = createSignal("");
  const level = createMemo(() => {
    const age = now() - Math.min(...alerts.map(a => a.since));
    return age >= 60 ? 3 : age >= 30 ? 2 : 1;
  });
  async function refresh() {
    try {
      const current = await invoke<Alert[]>("current_reminders");
      setAlerts(reconcile(current, { key: "key" }));
      if (!current.some(a => a.event === opened())) setOpened(undefined);
    } catch (e) { setError(String(e)); }
  }
  onMount(() => {
    const timer = setInterval(() => setNow(clock()), 1000);
    const listening = listen("reminders_changed", refresh);
    void listening.then(refresh);
    onCleanup(() => { clearInterval(timer); void listening.then(stop => stop()); });
  });
  return <main class="alarms" data-level={level()}>
    <header data-tauri-drag-region>
      <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
        <path d="M5 11a7 7 0 0 1 14 0c0 4 2 4 2 6H3c0-2 2-2 2-6ZM10 20q2 3 4 0M12 2v2"/>
      </svg>
      <h1>{alerts.length === 1 ? "Calendar reminder" : alerts.length + " reminders"}</h1>
      <strong role="status">{["Reminder", "Attention", "Urgent"][level()-1]}</strong>
    </header>
    <Show when={error()}><p role="alert">{error()}</p></Show>
    <div class="alarm-list">
      <For each={alerts}>{a => {
        const [minutes, setMinutes] = createSignal(5);
        const [busy, setBusy] = createSignal(false);
        async function answer(delay: number | null) {
          setBusy(true);
          setError("");
          try {
            await invoke("answer_reminder", { key: a.key, minutes: delay });
            await refresh();
          } catch (e) { setError("Couldn't save reminder. " + e); }
          finally { setBusy(false); }
        }
        return <article>
          <div class="alarm-calendar">{a.calendar}</div>
          <h2>{a.subject || "(No subject)"}</h2>
          <div class="alarm-when">{when(a, now())}</div>
          <Show when={a.location}><div class="alarm-location">{a.location}</div></Show>
          <footer>
            <button onClick={() => setOpened(a.event)}>Open event</button>
            <select aria-label="Snooze duration" onChange={e => setMinutes(Number(e.currentTarget.value))}>
              <For each={[1, 5, 10, 15, 30, 60]}>{n => <option value={n} selected={n === minutes()}>{n === 60 ? "1 hour" : n + " min"}</option>}</For>
            </select>
            <button class="primary" disabled={busy()} onClick={() => void answer(minutes())}>Snooze</button>
            <button disabled={busy()} onClick={() => void answer(null)}>Dismiss</button>
          </footer>
        </article>;
      }}</For>
    </div>
    <Show when={opened()}>{id => <EventDetails id={id()} revision={0} hideSource={!inbox} onClose={() => setOpened(undefined)}
      onOpenDetails={() => {}} onChanged={() => setOpened(undefined)} />}</Show>
  </main>;
}

// A standalone reminder process has no mail window or UI socket.
const inbox = await Window.getByLabel("main").catch(() => null);
await initPreferences();
initTheme();
followWindowIcon();
render(ReminderWindow, document.getElementById("root")!);
