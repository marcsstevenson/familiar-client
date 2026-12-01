import { choose, preferences } from "../preferences";
import type { Calendar } from "./proposals";
import type { CalendarView } from "./timeline";

export const calendarKey = (c: Calendar) => c.account + ":" + c.remote_id;
export const calendarView = () => preferences().calendar_view ?? "Week";
export const calendarEnabled = (c: Calendar) => !preferences().hidden_calendars?.includes(calendarKey(c));
export const calendarMuted = (c: Calendar) => !!preferences().muted_calendars?.includes(calendarKey(c));
export const writableCalendars = (calendars: Calendar[]) => calendars.filter(c => c.can_edit && calendarEnabled(c));
export const chooseView = (calendar_view: CalendarView) => choose({ calendar_view });

function setExcluded(c: Calendar, setting: "hidden_calendars" | "muted_calendars", excluded: boolean) {
  const keys = new Set(preferences()[setting]);
  if (excluded) keys.add(calendarKey(c));
  else keys.delete(calendarKey(c));
  choose({ [setting]: [...keys] });
}

export const setCalendarEnabled = (c: Calendar, enabled: boolean) => setExcluded(c, "hidden_calendars", !enabled);
export const toggleCalendarDisplay = (c: Calendar) => setExcluded(c, "muted_calendars", !calendarMuted(c));
