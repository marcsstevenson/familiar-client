// SPDX-License-Identifier: MIT OR Apache-2.0
//! `fam cal list` and `fam cal calendars` (WP 1.11): events and calendars
//! from the store.
//!
//! `famd` keeps each calendar's events for a window around today
//! (`[calendar] past` and `future`); these commands read the store directly,
//! so they work without the daemon and never touch the network.
//!
//! Times are shown in one zone: `--tz` (IANA or Windows name), otherwise
//! the machine's own. All-day events are dates, not instants, so they show
//! on their own dates in any zone.

use chrono::{DateTime, Datelike, Duration, NaiveDate};
use chrono_tz::Tz;
use familiar_config::Config;
use familiar_store::{Account, Calendar, CalendarId, EventRange, Reader};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::commands::auth::config;
use crate::daemon::DaemonPaths;
use crate::error::{CommandError, ErrorKind};
use crate::registry::{Access, Command, CommandSpec, Context};
use crate::tz;

/// `fam cal list`.
pub struct CalList;

/// Input for `fam cal list`.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CalListInput {
    /// A calendar's name (such as "Family Room") or a purpose from
    /// `[calendar.purposes]` (such as "family"). All calendars if left out.
    #[serde(default)]
    pub calendar: Option<String>,
    /// Only this account (its name in config.toml).
    #[serde(default)]
    pub account: Option<String>,
    /// First day: `today` (the default), `tomorrow`, `yesterday` or a date like 2026-11-05.
    #[serde(default)]
    pub from: Option<String>,
    /// How many days to list, from 1 to 366. Default 7.
    #[serde(default)]
    pub days: Option<u32>,
    /// Time zone to show times in, IANA (Pacific/Auckland) or Windows
    /// (New Zealand Standard Time). Default: this computer's.
    #[serde(default)]
    pub tz: Option<String>,
}

/// One event in `fam cal list`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct CalEvent {
    /// Local calendar ID.
    pub calendar_id: i64,
    /// Local event ID.
    pub id: i64,
    /// Account name.
    pub account: String,
    /// Calendar name.
    pub calendar: String,
    /// Subject.
    pub subject: String,
    /// Start: RFC 3339 in the output zone, or a date (YYYY-MM-DD) for all-day events.
    pub start: String,
    /// End: RFC 3339 in the output zone, or the day after the last day for all-day events.
    pub end: String,
    /// All-day event.
    pub all_day: bool,
    /// Location.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub location: String,
    /// Organiser's address.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub organizer: String,
    /// `free`, `tentative`, `busy`, `oof`, `workingElsewhere` or `unknown`.
    pub show_as: String,
    /// Cancelled meeting.
    pub cancelled: bool,
    /// Part of a recurring series.
    pub recurring: bool,
    /// Your response, when Graph gives one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response: Option<String>,
    /// The organiser's time zone (IANA), when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
}

/// Output of `fam cal list`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct CalListOutput {
    /// The zone times are shown in (IANA).
    pub time_zone: String,
    /// Start of the range (RFC 3339).
    pub from: String,
    /// End of the range, exclusive (RFC 3339).
    pub to: String,
    /// Calendars searched, as `account/calendar`.
    pub calendars: Vec<String>,
    /// Events, by start time.
    pub events: Vec<CalEvent>,
    /// Problems worth knowing, such as a calendar that has not synced yet
    /// or a range outside the synced window.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// `fam cal calendars`.
pub struct CalCalendars;

/// Input for `fam cal calendars`.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CalCalendarsInput {
    /// Only this account (its name in config.toml).
    #[serde(default)]
    pub account: Option<String>,
}

/// One calendar in `fam cal calendars`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct CalCalendar {
    /// Stable provider calendar ID.
    pub remote_id: String,
    /// Local calendar ID.
    pub id: i64,
    /// Provider colour, when supplied.
    pub color: Option<String>,
    /// Account name.
    pub account: String,
    /// Calendar name.
    pub name: String,
    /// The account's default calendar.
    pub is_default: bool,
    /// You can add and change events.
    pub can_edit: bool,
    /// Owner's address.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub owner: String,
    /// Purposes from `[calendar.purposes]` that point here.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub purposes: Vec<String>,
    /// Events on this device.
    pub events: i64,
    /// Start of the synced window (date), once a sync has run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced_from: Option<String>,
    /// End of the synced window (date, exclusive).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced_to: Option<String>,
    /// When the events last synced (RFC 3339, UTC).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_synced_at: Option<String>,
    /// The last sync error, if the last sync failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Output of `fam cal calendars`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct CalCalendarsOutput {
    /// Calendars, by account, the default first.
    pub calendars: Vec<CalCalendar>,
}

fn store_err(e: familiar_store::Error) -> CommandError {
    CommandError::internal(format!("store: {e}"))
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

fn open(paths: &DaemonPaths) -> Result<Reader, CommandError> {
    match Reader::open(&paths.store) {
        Ok(r) => Ok(r),
        Err(familiar_store::Error::NoStore(_)) => Err(CommandError::new(
            ErrorKind::NotFound,
            "nothing has synced on this device yet; start famd first",
        )),
        Err(e) => Err(store_err(e)),
    }
}

fn accounts(r: &Reader, only: Option<&str>) -> Result<Vec<Account>, CommandError> {
    let all = r.accounts().map_err(store_err)?;
    let picked: Vec<Account> = all
        .into_iter()
        .filter(|a| only.is_none_or(|k| a.key == k))
        .collect();
    if let (Some(k), true) = (only, picked.is_empty()) {
        return Err(CommandError::new(
            ErrorKind::NotFound,
            format!("account {k:?} has not synced on this device"),
        ));
    }
    Ok(picked)
}

fn date(secs: i64) -> String {
    DateTime::from_timestamp(secs, 0)
        .unwrap_or_default()
        .format("%Y-%m-%d")
        .to_string()
}

fn utc(secs: i64) -> String {
    DateTime::from_timestamp(secs, 0)
        .unwrap_or_default()
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

fn in_zone(secs: i64, zone: Tz) -> String {
    DateTime::from_timestamp(secs, 0)
        .unwrap_or_default()
        .with_timezone(&zone)
        .to_rfc3339()
}

/// Parses `--from` into a date, `today` being today in `zone` at `now`.
pub fn parse_day(from: Option<&str>, zone: Tz, now: i64) -> Result<NaiveDate, CommandError> {
    let today = DateTime::from_timestamp(now, 0)
        .unwrap_or_default()
        .with_timezone(&zone)
        .date_naive();
    let s = from.unwrap_or("today").trim().to_ascii_lowercase();
    match s.as_str() {
        "today" => Ok(today),
        "tomorrow" => Ok(today + Duration::days(1)),
        "yesterday" => Ok(today - Duration::days(1)),
        _ => NaiveDate::parse_from_str(&s, "%Y-%m-%d").map_err(|_| {
            CommandError::new(
                ErrorKind::Usage,
                format!("--from {s:?}: use today, tomorrow, yesterday or a date like 2026-11-05"),
            )
        }),
    }
}

/// Picks the calendars a `--calendar` value names.
fn pick_calendars(
    r: &Reader,
    accounts: &[Account],
    wanted: Option<&str>,
    cfg: Option<&Config>,
) -> Result<Vec<(Account, Calendar)>, CommandError> {
    let mut all = Vec::new();
    for a in accounts {
        for c in r.calendars(a.id).map_err(store_err)? {
            all.push((a.clone(), c));
        }
    }
    let Some(wanted) = wanted else {
        return Ok(all);
    };
    let purpose = cfg.and_then(|c| c.calendar.purposes.get(wanted));
    let picked: Vec<(Account, Calendar)> = all
        .iter()
        .filter(|(a, c)| match purpose {
            Some(p) => a.key == p.account && c.name.eq_ignore_ascii_case(&p.calendar),
            None => c.name.eq_ignore_ascii_case(wanted.trim()),
        })
        .cloned()
        .collect();
    if picked.is_empty() {
        let mut names: Vec<String> = all.iter().map(|(_, c)| format!("{:?}", c.name)).collect();
        names.sort();
        names.dedup();
        let what = match purpose {
            Some(p) => format!(
                "purpose {wanted:?} points to {:?} on {}, which has not synced on this device",
                p.calendar, p.account
            ),
            None => format!("no calendar called {wanted:?}"),
        };
        return Err(CommandError::new(
            ErrorKind::NotFound,
            if names.is_empty() {
                format!("{what}; no calendars have synced yet")
            } else {
                format!("{what}; calendars here: {}", names.join(", "))
            },
        ));
    }
    Ok(picked)
}

/// Lists events from the store at `paths`, as `fam cal list` does, with
/// `now` (Unix seconds) and `zone` given. Used by the command and by tests.
pub fn list_at(
    paths: &DaemonPaths,
    cfg: Option<&Config>,
    input: &CalListInput,
    zone: Tz,
    now: i64,
) -> Result<CalListOutput, CommandError> {
    let days = input.days.unwrap_or(7);
    if !(1..=366).contains(&days) {
        return Err(CommandError::new(
            ErrorKind::Usage,
            "--days must be between 1 and 366",
        ));
    }
    let first = parse_day(input.from.as_deref(), zone, now)?;
    let last = first + Duration::days(i64::from(days));
    let midnight = |d: NaiveDate| d.and_hms_opt(0, 0, 0).expect("midnight exists");
    let range = EventRange {
        start: tz::local_to_utc(midnight(first), zone).timestamp(),
        end: tz::local_to_utc(midnight(last), zone).timestamp(),
        floating_start: midnight(first).and_utc().timestamp(),
        floating_end: midnight(last).and_utc().timestamp(),
    };

    let mut reader = open(paths)?;
    reader
        .snapshot(|r| Ok(list_in(r, cfg, input, zone, range)))
        .map_err(store_err)?
}

fn event_summary(e: familiar_store::Event, a: &Account, c: &Calendar, zone: Tz) -> CalEvent {
    let d = e.data;
    let (start, end) = if d.is_all_day {
        (date(d.start_at), date(d.end_at))
    } else {
        (in_zone(d.start_at, zone), in_zone(d.end_at, zone))
    };
    CalEvent {
        calendar_id: c.id.0,
        id: e.id.0,
        account: a.key.clone(),
        calendar: c.name.clone(),
        subject: d.subject,
        start,
        end,
        all_day: d.is_all_day,
        location: d.location,
        organizer: d.organizer.addr,
        show_as: d.show_as,
        cancelled: d.is_cancelled,
        recurring: d.series_master_id.is_some() || d.kind != "singleInstance",
        response: d.response,
        time_zone: d.start_tz,
    }
}

/// Search the device's synced calendar events.
pub struct CalSearch;

/// Filters can be combined or used without search text.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
pub struct CalSearchInput {
    /// Text in the subject, location, notes preview, organiser or an attendee.
    pub query: String,
    /// Local calendar IDs to search. Omit to search every account's calendars.
    pub calendars: Option<Vec<i64>>,
    /// Earliest day to include (YYYY-MM-DD).
    pub from: Option<String>,
    /// Latest day to include (YYYY-MM-DD).
    pub to: Option<String>,
    /// Only events with file attachments.
    pub attachments: bool,
    /// Only events or recurring series created from an email.
    pub linked_email: bool,
    /// Time zone for date boundaries and results. Defaults to the computer's zone.
    pub tz: Option<String>,
}

impl Command for CalSearch {
    type Input = CalSearchInput;
    type Output = Vec<CalEvent>;
    const SPEC: CommandSpec = CommandSpec {
        path: &["cal", "search"],
        summary: "Search synced calendar events",
        description: "Finds events on this device in chronological order. Both dates are inclusive. Without dates the full synced calendar is searched.",
        access: Access::Read,
        errors: &[ErrorKind::Usage, ErrorKind::NotFound],
    };

    fn run(&self, _ctx: &Context<'_>, input: Self::Input) -> Result<Self::Output, CommandError> {
        let zone = zone_of(input.tz.as_deref())?;
        let mut range = EventRange::utc(i64::MIN, i64::MAX);
        let midnight = |day: NaiveDate| day.and_hms_opt(0, 0, 0).expect("midnight exists");
        let parse = |s: &str| {
            NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| {
                CommandError::new(
                    ErrorKind::Usage,
                    format!("invalid date {s:?}, use YYYY-MM-DD"),
                )
            })
        };
        if let Some(from) = &input.from {
            let start = midnight(parse(from)?);
            range.start = tz::local_to_utc(start, zone).timestamp();
            range.floating_start = start.and_utc().timestamp();
        }
        if let Some(to) = &input.to {
            let next = parse(to)?
                .succ_opt()
                .ok_or_else(|| CommandError::new(ErrorKind::Usage, "end date out of range"))?;
            let end = midnight(next);
            range.end = tz::local_to_utc(end, zone).timestamp();
            range.floating_end = end.and_utc().timestamp();
        }
        if range.floating_start >= range.floating_end {
            return Err(CommandError::new(
                ErrorKind::Usage,
                "From must be on or before To",
            ));
        }
        let query = input.query.trim().to_lowercase();
        let mut reader = open(&DaemonPaths::resolve()?)?;
        reader
            .snapshot(|r| {
                let mut calendars = std::collections::HashMap::new();
                for a in r.accounts()? {
                    for c in r.calendars(a.id)? {
                        if input
                            .calendars
                            .as_ref()
                            .is_none_or(|ids| ids.contains(&c.id.0))
                        {
                            calendars.insert(c.id, (a.clone(), c));
                        }
                    }
                }
                let ids: Vec<_> = calendars.keys().copied().collect();
                let events = if input.linked_email {
                    r.mail_linked_events_in(&ids, range)?
                } else {
                    r.events_in(&ids, range)?
                };
                Ok(events
                    .into_iter()
                    .filter(|e| {
                        let d = &e.data;
                        let contains = |s: &str| s.to_lowercase().contains(&query);
                        !d.is_cancelled
                            && (!input.attachments || d.has_attachments)
                            && (query.is_empty()
                                || [
                                    &d.subject,
                                    &d.location,
                                    &d.preview,
                                    &d.organizer.name,
                                    &d.organizer.addr,
                                ]
                                .into_iter()
                                .any(|s| contains(s))
                                || d.attendees
                                    .iter()
                                    .any(|a| contains(&a.name) || contains(&a.addr)))
                    })
                    .map(|e| {
                        let (account, cal) = &calendars[&e.data.calendar];
                        event_summary(e, account, cal, zone)
                    })
                    .collect())
            })
            .map_err(store_err)
    }
}

/// `fam cal show`.
pub struct CalShow;

/// Input for reading one local event.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CalShowInput {
    /// Local event ID from cal list.
    #[schemars(extend("x-positional" = 0))]
    pub event: i64,
}

/// Calendar events originating from a particular email.
pub struct MailEvents;

/// Message whose events to look up.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MailEventsInput {
    /// Local message ID.
    #[schemars(extend("x-positional" = 0))]
    pub message: i64,
}

/// An event the user can open from a message.
#[derive(Debug, Serialize, JsonSchema)]
pub struct LinkedEvent {
    /// Local event ID.
    pub id: i64,
    /// Current subject.
    pub subject: String,
    /// Local date and time, or just the date for an all-day event.
    pub start: String,
}

impl Command for MailEvents {
    type Input = MailEventsInput;
    type Output = Vec<LinkedEvent>;
    const SPEC: CommandSpec = CommandSpec {
        path: &["mail", "events"],
        summary: "List calendar events created from a message",
        description: "Shows one link per event or series available on this device.",
        access: Access::Read,
        errors: &[ErrorKind::NotFound],
    };

    fn run(&self, _ctx: &Context<'_>, input: Self::Input) -> Result<Self::Output, CommandError> {
        let reader = open(&DaemonPaths::resolve()?)?;
        Ok(reader
            .mail_events(familiar_store::MessageId(input.message))
            .map_err(store_err)?
            .into_iter()
            .map(|e| LinkedEvent {
                id: e.id.0,
                start: if e.data.is_all_day {
                    date(e.data.start_at)
                } else {
                    in_zone(e.data.start_at, tz::local_zone())
                },
                subject: e.data.subject,
            })
            .collect())
    }
}

/// A guest, their role, and their answer as last synced.
#[derive(Debug, Serialize, JsonSchema)]
pub struct CalGuest {
    /// Display name.
    pub name: String,
    /// Email address.
    pub addr: String,
    /// Required, optional or resource.
    pub kind: String,
    /// Guest's response.
    pub response: String,
}

/// Details for a single event. Timed values use the returned display zone.
#[derive(Debug, Serialize, JsonSchema)]
pub struct CalShowOutput {
    /// Local ID of the email from which this event or series was created.
    pub from_mail: Option<i64>,
    /// Event summary, including its calendar ID.
    pub event: CalEvent,
    /// Zone in which the start and end are returned.
    pub display_zone: String,
    /// The calendar permits changes.
    pub can_edit: bool,
    /// The account organised the event.
    pub is_organizer: bool,
    /// The stored occurrence has a series master that can be addressed.
    pub can_act_on_series: bool,
    /// The guests recorded on this event.
    pub attendees: Vec<CalGuest>,
    /// Minutes before the start, or null when off.
    pub reminder_minutes: Option<i64>,
    /// Locally cached plain-text excerpt of the notes.
    pub notes_preview: String,
}

impl Command for CalShow {
    type Input = CalShowInput;
    type Output = CalShowOutput;
    const SPEC: CommandSpec = CommandSpec {
        path: &["cal", "show"],
        summary: "Show an event, its guests, reminder and notes preview",
        description: "Reads a local event by ID, offline. Times use the event's original zone when known.",
        access: Access::Read,
        errors: &[ErrorKind::NotFound],
    };

    fn run(&self, _ctx: &Context<'_>, input: CalShowInput) -> Result<CalShowOutput, CommandError> {
        let mut reader = open(&DaemonPaths::resolve()?)?;
        reader
            .snapshot(|r| {
                let Some(mut event) = r.event(familiar_store::EventId(input.event))? else {
                    return Ok(None);
                };
                let Some(cal) = r.calendar(event.data.calendar)? else {
                    return Ok(None);
                };
                let Some(account) = r.accounts()?.into_iter().find(|a| a.id == cal.account) else {
                    return Ok(None);
                };
                let from_mail = r.event_mail(&event.data)?.map(|id| id.0);
                let d = &mut event.data;
                let zone = d
                    .start_tz
                    .as_deref()
                    .and_then(tz::parse_zone)
                    .unwrap_or_else(tz::local_zone);
                Ok(Some(CalShowOutput {
                    from_mail,
                    display_zone: zone.name().to_owned(),
                    can_edit: cal.can_edit,
                    is_organizer: d.is_organizer,
                    can_act_on_series: d.series_master_id.is_some(),
                    attendees: d
                        .attendees
                        .drain(..)
                        .map(|a| CalGuest {
                            name: a.name,
                            addr: a.addr,
                            kind: a.kind,
                            response: a.response,
                        })
                        .collect(),
                    reminder_minutes: d.reminder_minutes,
                    notes_preview: std::mem::take(&mut d.preview),
                    event: event_summary(event, &account, &cal, zone),
                }))
            })
            .map_err(store_err)?
            .ok_or_else(|| {
                CommandError::new(ErrorKind::NotFound, format!("no event {}", input.event))
            })
    }
}

fn list_in(
    r: &Reader,
    cfg: Option<&Config>,
    input: &CalListInput,
    zone: Tz,
    range: EventRange,
) -> Result<CalListOutput, CommandError> {
    let accts = accounts(r, input.account.as_deref())?;
    let cals = pick_calendars(r, &accts, input.calendar.as_deref(), cfg)?;
    let mut warnings = Vec::new();
    for (a, c) in &cals {
        match (c.window_start, c.window_end) {
            (Some(ws), Some(we)) => {
                if range.floating_start < ws || range.floating_end > we + 86_400 {
                    warnings.push(format!(
                                "{}/{}: this device keeps events from {} to {}; the rest of the range is not synced",
                                a.key,
                                c.name,
                                date(ws),
                                date(we)
                            ));
                }
            }
            _ => warnings.push(format!("{}/{}: not synced yet", a.key, c.name)),
        }
    }
    let ids: Vec<CalendarId> = cals.iter().map(|(_, c)| c.id).collect();
    let events = r.events_in(&ids, range).map_err(store_err)?;
    let lookup = |id: CalendarId| cals.iter().find(|(_, c)| c.id == id);
    let mut events: Vec<CalEvent> = events
        .into_iter()
        .filter_map(|e| {
            let (a, c) = lookup(e.data.calendar)?;
            Some(event_summary(e, a, c, zone))
        })
        .collect();
    // By day in the output zone, all-day events first, then by start time.
    events.sort_by(|a, b| {
        (
            &a.start[..10.min(a.start.len())],
            !a.all_day,
            &a.start,
            a.id,
        )
            .cmp(&(
                &b.start[..10.min(b.start.len())],
                !b.all_day,
                &b.start,
                b.id,
            ))
    });
    Ok(CalListOutput {
        time_zone: zone.name().to_string(),
        from: in_zone(range.start, zone),
        to: in_zone(range.end, zone),
        calendars: cals
            .iter()
            .map(|(a, c)| format!("{}/{}", a.key, c.name))
            .collect(),
        events,
        warnings,
    })
}

/// Lists calendars from the store at `paths`, as `fam cal calendars` does.
pub fn calendars_at(
    paths: &DaemonPaths,
    cfg: Option<&Config>,
    account: Option<&str>,
) -> Result<CalCalendarsOutput, CommandError> {
    let mut reader = open(paths)?;
    reader
        .snapshot(|r| Ok(calendars_in(r, cfg, account)))
        .map_err(store_err)?
}

fn calendars_in(
    r: &Reader,
    cfg: Option<&Config>,
    account: Option<&str>,
) -> Result<CalCalendarsOutput, CommandError> {
    let accts = accounts(r, account)?;
    let mut out = Vec::new();
    for a in &accts {
        let states = r.sync_states(a.id).map_err(store_err)?;
        for c in r.calendars(a.id).map_err(store_err)? {
            let state = states
                .iter()
                .find(|s| s.resource == format!("events:{}", c.remote_id));
            let purposes = cfg
                .map(|cfg| {
                    cfg.calendar
                        .purposes
                        .iter()
                        .filter(|(_, p)| {
                            p.account == a.key && p.calendar.eq_ignore_ascii_case(&c.name)
                        })
                        .map(|(k, _)| k.clone())
                        .collect()
                })
                .unwrap_or_default();
            out.push(CalCalendar {
                remote_id: c.remote_id.clone(),
                id: c.id.0,
                color: c.color.clone(),
                account: a.key.clone(),
                name: c.name.clone(),
                is_default: c.is_default,
                can_edit: c.can_edit,
                owner: c.owner.addr.clone(),
                purposes,
                events: r.event_count(c.id).map_err(store_err)?,
                synced_from: c.window_start.map(date),
                synced_to: c.window_end.map(date),
                last_synced_at: state.and_then(|s| s.synced_at).map(utc),
                error: state.and_then(|s| s.last_error.clone()),
            });
        }
    }
    Ok(CalCalendarsOutput { calendars: out })
}

fn zone_of(name: Option<&str>) -> Result<Tz, CommandError> {
    match name {
        None => Ok(tz::local_zone()),
        Some(n) => tz::parse_zone(n).ok_or_else(|| {
            CommandError::new(
                ErrorKind::Usage,
                format!("--tz {n:?}: not an IANA or Windows time zone"),
            )
        }),
    }
}

/// `HH:MM` of an RFC 3339 time.
fn hm(t: &str) -> &str {
    t.get(11..16).unwrap_or(t)
}

impl Command for CalList {
    type Input = CalListInput;
    type Output = CalListOutput;
    const SPEC: CommandSpec = CommandSpec {
        path: &["cal", "list"],
        summary: "List events in a date range",
        description: "Lists events from the calendars on this device for --days days (default 7) from --from (default today), in --tz or this computer's time zone. --calendar takes a calendar name or a purpose from [calendar.purposes]. Reads the store, so it works without famd; famd keeps events for the window set by [calendar] past and future.",
        access: Access::Read,
        errors: &[ErrorKind::Usage, ErrorKind::Config, ErrorKind::NotFound],
    };

    fn run(&self, _ctx: &Context<'_>, input: CalListInput) -> Result<CalListOutput, CommandError> {
        let zone = zone_of(input.tz.as_deref())?;
        let cfg = config()?;
        list_at(&DaemonPaths::resolve()?, cfg.as_ref(), &input, zone, now())
    }

    fn render_text(&self, o: &CalListOutput) -> String {
        let day_of = |t: &str| NaiveDate::parse_from_str(t.get(..10).unwrap_or(t), "%Y-%m-%d").ok();
        let (Some(first), Some(to)) = (day_of(&o.from), day_of(&o.to)) else {
            return serde_json::to_string_pretty(o).unwrap_or_default();
        };
        let many = {
            let mut c: Vec<&str> = o.events.iter().map(|e| e.calendar.as_str()).collect();
            c.sort();
            c.dedup();
            c.len() > 1
        };
        // The days each event is listed on: every day of an all-day event,
        // and the start day of a timed one.
        let spans: Vec<(NaiveDate, NaiveDate)> = o
            .events
            .iter()
            .filter_map(|e| {
                let s = day_of(&e.start)?;
                let last = if e.all_day {
                    day_of(&e.end).map_or(s, |end| (end - Duration::days(1)).max(s))
                } else {
                    s
                };
                Some((s, last))
            })
            .collect();
        let mut s = String::new();
        let mut day = first;
        while day < to {
            let mut lines = Vec::new();
            for (e, (from, last)) in o.events.iter().zip(&spans) {
                if day < *from || day > *last {
                    continue;
                }
                let when = if e.all_day {
                    "all day    ".to_string()
                } else {
                    let extra = match (day_of(&e.start), day_of(&e.end)) {
                        (Some(a), Some(b)) if b > a && hm(&e.end) != "00:00" => {
                            format!(" (+{}d)", (b - a).num_days())
                        }
                        (Some(a), Some(b)) if (b - a).num_days() > 1 => {
                            format!(" (+{}d)", (b - a).num_days() - 1)
                        }
                        _ => String::new(),
                    };
                    format!("{}-{}{extra}", hm(&e.start), hm(&e.end))
                };
                let mut line = format!("  {when}  {}", e.subject.trim());
                if e.subject.trim().is_empty() {
                    line.push_str("(no subject)");
                }
                if !e.location.is_empty() {
                    line.push_str(&format!(" @ {}", e.location));
                }
                let length = (*last - *from).num_days() + 1;
                if length > 1 {
                    line.push_str(&format!(
                        " (day {} of {length})",
                        (day - *from).num_days() + 1
                    ));
                }
                if many {
                    line.push_str(&format!(" [{}]", e.calendar));
                }
                if e.cancelled {
                    line.push_str(" (cancelled)");
                }
                lines.push(line);
            }
            if !lines.is_empty() {
                if !s.is_empty() {
                    s.push('\n');
                }
                s.push_str(&format!(
                    "{} {} {}\n",
                    day.format("%a"),
                    day.day(),
                    day.format("%b %Y")
                ));
                for l in lines {
                    s.push_str(&l);
                    s.push('\n');
                }
            }
            day += Duration::days(1);
        }
        if s.is_empty() {
            s.push_str(&format!("No events from {first} to {to}.\n"));
        }
        s.push_str(&format!("\nTimes in {}.", o.time_zone));
        for w in &o.warnings {
            s.push_str(&format!("\nNote: {w}"));
        }
        s
    }
}

impl Command for CalCalendars {
    type Input = CalCalendarsInput;
    type Output = CalCalendarsOutput;
    const SPEC: CommandSpec = CommandSpec {
        path: &["cal", "calendars"],
        summary: "List the calendars on this device",
        description: "Lists each account's calendars with how many events are on this device, the synced window, the last sync and any error, and the purposes from [calendar.purposes] that point to each.",
        access: Access::Read,
        errors: &[ErrorKind::Config, ErrorKind::NotFound],
    };

    fn run(
        &self,
        _ctx: &Context<'_>,
        input: CalCalendarsInput,
    ) -> Result<CalCalendarsOutput, CommandError> {
        let cfg = config()?;
        calendars_at(
            &DaemonPaths::resolve()?,
            cfg.as_ref(),
            input.account.as_deref(),
        )
    }

    fn render_text(&self, o: &CalCalendarsOutput) -> String {
        if o.calendars.is_empty() {
            return "No calendars have synced on this device yet.".into();
        }
        let mut s = String::new();
        for c in &o.calendars {
            s.push_str(&format!("{}/{}", c.account, c.name));
            if c.is_default {
                s.push_str(" (default)");
            }
            if !c.purposes.is_empty() {
                s.push_str(&format!(" purpose {}", c.purposes.join(", ")));
            }
            s.push_str(&format!(": {} events", c.events));
            if let (Some(f), Some(t)) = (&c.synced_from, &c.synced_to) {
                s.push_str(&format!(" from {f} to {t}"));
            } else {
                s.push_str(", not synced yet");
            }
            s.push('\n');
            if let Some(e) = &c.error {
                s.push_str(&format!("  error: {e}\n"));
            }
        }
        s.pop();
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn from_words_and_dates() {
        // 2026-11-04T23:00Z is already 5 Nov in Auckland.
        let now = 1_793_833_200;
        let nz = Tz::Pacific__Auckland;
        assert_eq!(parse_day(None, nz, now).unwrap().to_string(), "2026-11-05");
        assert_eq!(
            parse_day(None, Tz::UTC, now).unwrap().to_string(),
            "2026-11-04"
        );
        assert_eq!(
            parse_day(Some("Tomorrow"), nz, now).unwrap().to_string(),
            "2026-11-06"
        );
        assert_eq!(
            parse_day(Some("2026-12-20"), nz, now).unwrap().to_string(),
            "2026-12-20"
        );
        assert_eq!(
            parse_day(Some("next tuesday"), nz, now).unwrap_err().kind,
            ErrorKind::Usage
        );
    }
}
