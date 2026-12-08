// The message context menu: the everyday actions plus reporting junk and
// phishing. Each item runs the same registry command as `fam` (`fam mail
// report` for the reports), so it goes through the op queue and works offline.
import { For, Show, createSignal, onMount } from "solid-js";
import { isCommandError, run } from "../api";
import { PermanentReportDialog } from "../spam/PermanentReportDialog";
import { keyFor } from "../actions/registry";
import { mouseTip } from "../onboarding/getStarted";
import { countLabel, deleteMessages, deletesForGood, followUpView, notify, removeFromList, searchQuery, setMovePicker, setSpamDialog, spamSettings } from "../state";
import { type Row, refreshViews } from "./api";
import { snoozeChoices, snoozeLabel } from "./format";

export function MessageMenu(props: {
  row: Row;
  /** Open for the multiple selection rather than `row` alone. */
  multi?: { ids: number[]; accounts: string[] };
  x: number;
  y: number;
  onClose: () => void;
  onOpenReader?: (row: Row) => void;
  /** Shows "Add to calendar…" first (the reading pane's More actions). */
  onAddToCalendar?: () => void;
  /** Opens on the snooze times (the snooze key). */
  snoozing?: boolean;
}) {
  // A copy: the menu closes (and its props go stale) before a command runs.
  const row = { ...props.row };
  const multi = props.multi ? { ids: [...props.multi.ids], accounts: [...props.multi.accounts] } : null;
  const ids = multi?.ids ?? [row.id];
  /** "Archived" for one message, "Archived: 3 messages" for several. */
  const counted = (label: string) => (multi ? `${label}: ${countLabel(ids.length)}` : label);
  let box!: HTMLElement;

  onMount(() => {
    // Keep the menu inside the window.
    const r = box.getBoundingClientRect();
    box.style.left = `${Math.max(4, Math.min(props.x, window.innerWidth - r.width - 4))}px`;
    box.style.top = `${Math.max(4, Math.min(props.y, window.innerHeight - r.height - 4))}px`;
    box.querySelector<HTMLElement>(props.snoozing ? ".snooze-choices button" : "button")?.focus();
  });

  async function act(label: string, job: () => Promise<unknown>) {
    props.onClose();
    try {
      await job();
      notify(counted(label));
    } catch (e) {
      notify(isCommandError(e) ? e.message : String(e), true);
    }
  }

  /** For an action that takes the messages out of the list: opens the next one. */
  function leave(label: string, job: () => Promise<unknown>) {
    props.onClose();
    void removeFromList(ids, counted(label), job);
  }

  const [permanentReport, setPermanentReport] = createSignal(false);
  const inFollowUp = () => followUpView() && searchQuery() === null;

  function removeFollowUp() {
    const cancel = () => run("followup.cancel", { messages: ids });
    if (inFollowUp()) leave("Removed from Follow up", cancel);
    else void act("Removed from Follow up", () => cancel().then(refreshViews));
  }

  // The snooze choices open in place of the menu's lower part.
  const [snoozing, setSnoozing] = createSignal(props.snoozing ?? false);
  const [when, setWhen] = createSignal("");

  function snooze(until: string, at?: string) {
    if (!until.trim()) return;
    leave(at ? `Snoozed until ${at}` : "Snoozed", () => run("mail.snooze", { messages: ids, until }));
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      props.onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = [...box.querySelectorAll<HTMLElement>("[role=menuitem]")];
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  };

  return (
    <Show when={!permanentReport()} fallback={
      <PermanentReportDialog row={row} onClose={props.onClose}
        onConfirm={(remember, phishing) => leave("Permanent report saved", () =>
          run("mail.report", { messages: ids, remember, phishing }))} />
    }>
    <div
      class="folder-menu-backdrop"
      role="dialog"
      aria-label={multi ? countLabel(ids.length) : `Message ${row.subject || "(no subject)"}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <div class="folder-menu" role="menu" ref={(el) => (box = el)} style={{ left: `${props.x}px`, top: `${props.y}px` }}>
        <Show when={multi}>
          <div class="menu-heading">{countLabel(ids.length)}</div>
        </Show>
        <Show when={!multi && props.onOpenReader}>
          {(open) => <button role="menuitem" onClick={() => {
            const launch = open();
            props.onClose();
            launch(row);
          }}>Open in new window</button>}
        </Show>
        <Show when={!multi && props.onAddToCalendar}>
          {(add) => (
            <>
              <button
                role="menuitem"
                title="Add the events in this email to a calendar (Ctrl+Shift+A)"
                onClick={() => {
                  props.onClose();
                  add()();
                }}
              >
                Add to calendar…
              </button>
              <hr class="menu-rule" />
            </>
          )}
        </Show>
        <Show when={multi || !row.is_read}>
          <button role="menuitem" onClick={() => act("Marked read", () => run("mail.read", { messages: ids, unread: false }))}>
            Mark read
          </button>
        </Show>
        <Show when={multi || row.is_read}>
          <button role="menuitem" onClick={() => act("Marked unread", () => run("mail.read", { messages: ids, unread: true }))}>
            Mark unread
          </button>
        </Show>
        <Show when={multi || !row.is_flagged}>
          <button role="menuitem" onClick={() => act("Flagged", () => run("mail.flag", { messages: ids, clear: false }))}>
            Flag
          </button>
        </Show>
        <Show when={multi || row.is_flagged}>
          <button role="menuitem" onClick={() => act("Flag cleared", () => run("mail.flag", { messages: ids, clear: true }))}>
            Clear flag
          </button>
        </Show>
        <Show when={!multi && row.follow_up_due === null}>
          <button
            role="menuitem"
            title="If nobody else writes in this conversation within 3 days, it shows in Follow up"
            onClick={() => act("Reminder set for 3 days", () => run("followup.add", { messages: ids, days: 3 }).then(refreshViews))}
          >
            Remind me if no reply
          </button>
        </Show>
        <Show when={multi ? inFollowUp() : row.follow_up_due !== null}>
          <button role="menuitem" onClick={removeFollowUp}>
            Remove from Follow up
          </button>
        </Show>
        <button
          role="menuitem"
          onClick={() => {
            props.onClose();
            setMovePicker({ ids, accounts: multi?.accounts ?? [row.account] });
          }}
        >
          Move to folder…
        </button>
        <button role="menuitem" onClick={() => { mouseTip("archive"); void leave("Archived", () => run("mail.archive", { messages: ids })); }}>
          Archive<MenuKey id="archive" />
        </button>
        <button
          role="menuitem"
          onClick={() => {
            props.onClose();
            mouseTip("delete");
            deleteMessages(ids);
          }}
        >
          {deletesForGood() ? "Delete for good…" : "Delete"}<MenuKey id="delete" />
        </button>
        <Show when={!multi && row.snoozed_until}>
          {(t) => (
            <button
              role="menuitem"
              title={`Snoozed until ${snoozeLabel(t())}; bring it back to the Inbox now`}
              onClick={() => leave("Unsnoozed", () => run("mail.unsnooze", { messages: ids }))}
            >
              Unsnooze
            </button>
          )}
        </Show>
        <button
          role="menuitem"
          aria-expanded={snoozing()}
          title="Move it to Snoozed; it comes back to the Inbox, unread, at the time you pick (while Familiar is running)"
          onClick={() => {
            setSnoozing(!snoozing());
            box.querySelector<HTMLElement>(".snooze-choices button")?.focus();
          }}
        >
          {row.snoozed_until ? "Snooze until another time…" : "Snooze…"}<MenuKey id="snooze" />
        </button>
        <Show when={snoozing()}>
          <div class="snooze-choices">
            <For each={snoozeChoices()}>
              {(c) => (
                <button role="menuitem" onClick={() => snooze(c.until, c.at)}>
                  <span>{c.label}</span>
                  <span class="snooze-at">{c.at}</span>
                </button>
              )}
            </For>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                snooze(when());
              }}
            >
              <input
                type="text"
                aria-label="Snooze until"
                placeholder="fri 2pm, 3h, 7d, 21 nov 8am"
                value={when()}
                onInput={(e) => setWhen(e.currentTarget.value)}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </form>
          </div>
        </Show>
        <hr class="menu-rule" />
        <Show when={!multi && spamSettings.accounts.includes(row.account)}>
          <button
            role="menuitem"
            title="See how likely this is to be spam or a scam, from the mail server's checks and the AI tool"
            onClick={() => {
              props.onClose();
              setSpamDialog({ message: row.id });
            }}
          >
            Check for spam or scam
          </button>
        </Show>
        <button
          role="menuitem"
          title="Report as spam. Messages already in Junk are marked read and moved to Trash."
          onClick={() => leave("Reported as junk", () => run("mail.report", { messages: ids }))}
        >
          Report junk
        </button>
        <Show when={!multi && row.in_junk}>
          <button
            role="menuitem"
            title="Tell your mail provider this isn't spam, and move it to the Inbox"
            onClick={() => leave("Reported as not junk", () => run("mail.report", { messages: ids, not_junk: true }))}
          >
            Not junk
          </button>
        </Show>
        <button
          role="menuitem"
          class="danger"
          title="Report as phishing. Messages already in Junk are marked read and moved to Trash."
          onClick={() => leave("Reported as phishing", () => run("mail.report", { messages: ids, phishing: true }))}
        >
          Report phishing (scam)
        </button>
        <Show when={!multi && row.from_addr?.includes("@") && !row.is_draft}>
          <button role="menuitem" onClick={() => setPermanentReport(true)}>Always report spam or phishing…</button>
        </Show>
      </div>
    </div>
    </Show>
  );
}

/** The key that does the same as a menu item, shown at its right. */
function MenuKey(props: { id: string }) {
  return <Show when={keyFor(props.id)}>{(k) => <kbd class="menu-key">{k()}</kbd>}</Show>;
}
