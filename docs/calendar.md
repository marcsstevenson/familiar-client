# Calendar read

WP 1.11. `famd` keeps each account's calendars and their events on this
device; `fam cal list` and `fam cal calendars` read them from the store, so
they work without the daemon and offline.

## What is kept

- Every calendar Graph lists for the account (`/me/calendars`), including
  shared calendars you have added.
- Events from `[calendar] past` before today to `[calendar] future` after it
  (defaults `3m` and `1y`):

  ```toml
  [calendar]
  past = "3m"
  future = "1y"
  ```

- Recurring series as the server expands them: each occurrence and exception
  is its own event. Series masters are not stored. calendarView delta gives
  an occurrence only its ID, type, times and series master, so its subject,
  location, organiser, all-day flag and zone are copied from the master
  (fetched once per series per sync). Any other event that arrives without
  a subject is fetched in full by its ID.

## How it syncs

The engine polls calendars every 5 minutes, before mail folders, so a long
first mail sync doesn't hold them up. For each calendar:

1. `GET /me/calendars/{id}/calendarView/delta?startDateTime=..&endDateTime=..`
   with `Prefer: outlook.timezone="UTC"`. The window is midnight UTC
   `past` days ago to midnight after `future` days from today.
2. The `nextLink` is saved after each page (resource `events:<calendar id>`
   in `sync_state`), the `deltaLink` at the end. Later polls bring only
   changes.
3. Once a day the window moves on. The saved link belongs to the old window,
   so a new *full round* runs; events it doesn't list are removed at its
   end. A 410 also starts a full round.
4. Graph can report changed events just outside the window; they are not
   stored. A calendar that fails (a shared calendar that refuses delta, say)
   records the error and the others carry on; `fam cal calendars` shows it.

Times are stored as Unix seconds, UTC. All-day events are stored as midnight
UTC of their dates and are matched by date, so they show on their own days in
any zone.

## Search

In the full calendar, choose **Search events** to search locally synced subjects,
locations, notes previews, organisers and attendees. Open **Filters** to choose
calendars across accounts or set inclusive From and To dates. Date filters include
events that span the selected day. Leave either date blank for an open-ended search.

**Attachments** finds events with attached files. **Linked email** finds events
created from an email in Familiar, including occurrences of a linked series.
Both filters work with an empty search box and can be combined. The same search
is available with `fam cal search`, for example `fam cal search --linked-email`.

## Time zones

Familiar uses IANA zone names (`Pacific/Auckland`) everywhere. Graph and
Outlook often use Windows names (`New Zealand Standard Time`), so
`familiar_core::tz` maps between them with CLDR's `windowsZones.xml`
(generated into `crates/core/src/tz_table.rs` by
`scripts/gen-windows-zones.py`). Reads accept either name; the organiser's
zone (`originalStartTimeZone`) is stored as IANA. Writes (Phase 2) will send
Windows names, which the consumer service handled more reliably in one past
session.

## Commands

```text
fam cal list [--calendar <name or purpose>] [--account <name>]
             [--from today|tomorrow|yesterday|YYYY-MM-DD] [--days N] [--tz <zone>]
fam cal calendars [--account <name>]
```

`--calendar` takes a calendar's name, case-insensitive, or a purpose from
`[calendar.purposes]` (`--calendar family`). `--tz` takes an IANA or Windows
name; the default is this computer's zone. `--json` gives RFC 3339 times in
that zone, and dates for all-day events (end exclusive). A range outside the
synced window, or a calendar that hasn't synced yet, adds a note. In the
text output, all-day events come first each day and a multi-day all-day event
is listed on every day it covers (`(day 2 of 4)`); a timed event that ends on
a later day shows `(+1d)`.

```text
$ fam cal list --calendar family --days 14
Thu 5 Nov 2026
  17:00-18:00  Junior practice @ Club grounds

Thu 12 Nov 2026
  17:00-18:00  Junior practice @ Club grounds

Times in Pacific/Auckland.
```

## Events an email suggests

`fam cal propose --from-mail <id>` (AI events plan, WP AI.1) says which
events an email suggests, without adding anything:

- **A meeting request** comes back as an `invitation` with the meeting's
  local event ID, to answer with `fam cal rsvp`; a cancellation, to remove
  with `fam cal delete`. Adding it again would make a second copy. If the
  meeting hasn't synced to this device yet, there is a note to try again
  in a few minutes and no events.
- **`.ics` attachments** give each of their events: subject, start, end,
  zone (`TZID`, IANA or Windows), location, description, UID and a simple
  repeat (`FREQ`, `INTERVAL`, `BYDAY`, `UNTIL`, `COUNT`). Repeats Familiar
  can't set (`BYMONTHDAY`, `2TU`) give the first date with a note.
- **Otherwise** the subject, date, time and place `fam cal add --from-mail`
  would guess.

Each event's `start` and `end` are in `fam cal add`'s form
(`2026-11-21 18:30`, or a date for all day, the end being the last day) in
its `time_zone`, and `repeat` maps to `--repeat`, `--every`, `--on`,
`--until` and `--count`. `already` is the ID of an event in the account's
calendars with the same UID, or the same subject starting within a minute.
Invitations and attachments are read through famd; without it there is a
note and only the text is used.

### Add to calendar in the app

The reading pane's **Add to calendar** button (Ctrl+Shift+A) runs
`fam cal propose` on the open message and shows what it found:

- Each event can be changed before it is added: subject, date, times, all
  day, zone, location and repeat. The repeat is shown in words with how many
  times it happens; **change** opens the repeat editor. Events already in a
  calendar start unticked.
- One calendar for all of them, picked from every writable calendar on
  every account. It starts on the calendar last used for that sender, else
  the receiving account's main calendar. The email stays open beside the editor.
  **Show day** selects a draft. Its schedule follows changes to the date, time
  zone and destination and highlights appointments that overlap its proposed time.
- For ordinary mail, edit the subject and optionally copy the email text into notes.
  **Invite email participants** previews the guests for that draft. Own addresses
  and repeated addresses are excluded. **Add and send invitations** confirms the list.
- **Add** runs `fam cal add --from-mail` once per ticked event, and the
  dialog then offers **Undo**, which deletes them again.
- A meeting request shows the meeting with **Accept**, **Tentative** and
  **Decline** (`fam cal rsvp`, with `--no-reply` when "Tell the organiser"
  is unticked) instead.

When `[ai]` is on (see [ai.md](ai.md)), the dialog says which tool the email
may go to while it waits. Closing it then leaves the tool to finish or time
out on its own.

### Full calendar in the app

Select **Calendar** beside Familiar in the title bar to return to your last
calendar date and view. To carry a date or open event over from the day panel,
choose **Open full calendar** there or in the event's details. Use the mini month to pick a date,
or step through the current view with the arrow buttons or the Left and Right arrow keys.
**3-day** starts on the selected date and shows three days side by side.
**Fortnight** shows two Monday-to-Sunday weeks with room for five events per day and wrapped titles.
Roll the wheel down or up to move forward or back one fortnight. In a short window,
scroll to the end of the grid first. The wheel also pages Month and 3-day wherever
the grid or header fits vertically. Over a scrollable timeline it scrolls the hours.
Right-click an event in any view or the day panel to open it, edit it, respond to an invitation,
or confirm a deletion or cancellation. The available actions depend on your role and calendar permissions.
In Month and Fortnight, double-click empty space in a day to create an event, or drag across
days in either direction to include them in one event. The height of the first
click sets the start time to the nearest hour from 6 am to 6 pm. Three quarters
down gives 3 pm. The suggested end is an hour later on the last selected day.
Click a date number or **more** to open its day. In Day, 3-day and Week, select a half-hour
to start an event.

When creating an event, including from an email, use **Reminder** to keep the
calendar default, turn reminders off, or get one at the start or in advance.
Choose **Custom…** to enter the number of minutes before the start.

Use **Configure** to choose which calendars appear in the sidebar. Click a calendar's
pill to hide its events across calendar views, including the mail day panel. Its dot
becomes hollow. Click the pill again to show its events. Enabled writable calendars
remain available when creating events. Familiar remembers both choices on this device.

The **Mail** tab returns to the open message and list. A `fam ui open` or
`fam ui folder` request also returns to Mail and selects its requested item.

### Day calendar in the app

In Mail, choose **Show day panel** at the right of the title bar (Ctrl+Shift+L) to see the local day
beside the message you're reading. Use Today, the arrows or the date picker to
navigate. Calendars lists the visible calendars across accounts, including
read-only ones. Expand an appointment to see its time, location and calendar.
Click a half-hour slot or New event to add an appointment to a writable
calendar. Offline saves queue on this device and sync when famd can connect.
The panel overlays the reader in narrow windows. Escape or **Close day panel**
closes it. Switching tabs remembers whether the panel was open in Mail.

### Desktop reminders

An event with a reminder opens a window above other apps when the reminder
is due. **At the start** rings at the event time. All-day reminders count
back from local midnight. If you close the main window, a running `famd`
can still launch the reminder window when the desktop app is installed
beside it. After sleep or a restart, Familiar catches up on reminders for
upcoming and ongoing events and those that ended in the past two hours.

The header turns amber after 30 seconds and red after a minute. The sound
repeats more often, about every 15 seconds at the highest level. On Windows
it uses your system sounds and a red exclamation mark replaces the usual
taskbar badge. On Linux, sound requires `canberra-gtk-play`.

**Open event** shows the details and leaves the reminder active. Choose
a delay and **Snooze** to restart the alert later, or **Dismiss** to stop
it for that occurrence. Each choice applies only on this device and
survives a restart. When all reminders are handled, the window closes
and the usual badge returns.

### Open and change an event

Click an appointment to see its calendar, dates, time zone, organiser,
guest responses, reminder and cached notes preview. The same details are
available offline with `fam cal show <event-id>`. Find the ID with
`fam cal list --json`.

On a writable calendar, an organiser can edit the title, times, location
and reminder, delete a personal event, or cancel a meeting. Familiar shows
the guests before you confirm a cancellation. Invitees can change their
reminder or choose Accept, Tentative or Decline, with the option to tell
the organiser. Read-only calendars show details for inspection.

Recurring meetings default to **This occurrence**. Select **Entire series**
before an edit, cancellation or RSVP to apply it to the series. To reschedule
the series, enter the start and end of its first event. Edits and answers
use the same offline queue as the CLI. A server refusal restores the
previous calendar data.
