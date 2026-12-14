// An alarm must never restore mail windows or change the saved desktop session.
if (location.hash === "#reminders") {
  await import("./calendar/ReminderWindow");
} else {
  await import("./main");
}
export {};
