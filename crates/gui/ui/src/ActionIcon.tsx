// Decorative only. The button label supplies the accessible name.
const paths = {
  back: "M20 12H4m7-7-7 7 7 7",
  calendar: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16",
  check: "m4 12 5 5L20 6",
  close: "m6 6 12 12M18 6 6 18",
  edit: "m15 5 4 4M4 20l1-5L17 3l4 4L9 19z",
  mail: "M3 5h18v14H3zM3 6l9 7 9-7",
  merge: "M5 21v-3c0-4 7-4 7-9V3m7 18v-3c0-4-7-4-7-9M7 8l5-5 5 5",
  move: "M10 20H3V5h17v5M7 3v4m8-4v4M3 10h17m-9 6h11m-4-4 4 4-4 4",
  retry: "M4 5v6h6M4 11a8 8 0 1 1 1 6",
  send: "M3 3l18 9-18 9 3-9zM6 12h15",
  time: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  tentative: "M8 8a4 4 0 1 1 6 3.5Q12 13 12 15m0 4v.2",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7",
  warning: "M12 3 2 21h20zM12 10v4m0 3v.2",
};

export function ActionIcon(props: { name: keyof typeof paths }) {
  return <svg class="action-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d={paths[props.name]} />
  </svg>;
}
