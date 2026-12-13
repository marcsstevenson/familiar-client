// SPDX-License-Identifier: MIT OR Apache-2.0
//! Device-local calendar alarms. Only the desktop process holding the lock
//! records decisions. When it isn't running, famd checks for work to show.

use crate::{daemon::DaemonPaths, tz};
use chrono::DateTime;
use familiar_store::{Event, Reader};
use fs4::fs_std::FileExt;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io,
    time::SystemTime,
};

/// One occurrence in the reminder window.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Alert {
    /// Occurrence and scheduled reminder, independent of ordinary edits.
    pub key: String,
    /// Local ID for opening the event.
    pub event: i64,
    /// Display name.
    pub subject: String,
    /// Meeting place.
    pub location: String,
    /// Account and calendar.
    pub calendar: String,
    /// Local midnight for all-day events, otherwise the event instant.
    pub start: i64,
    /// Whether to omit the time.
    pub all_day: bool,
    /// When this alert first rang, or its snooze deadline.
    pub since: i64,
}

/// Unix seconds on this device.
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// Keep one presenter per store, even when reopening the main app.
pub fn claim(paths: &DaemonPaths) -> io::Result<Option<File>> {
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(paths.data_dir.join("reminders.lock"))?;
    Ok(file.try_lock_exclusive()?.then_some(file))
}

// Missing = never presented, null = dismissed, timestamp = ringing or snoozed.
type Decisions = BTreeMap<String, Option<i64>>;
const CATCH_UP: i64 = 2 * 3600;

fn read(paths: &DaemonPaths) -> io::Result<Decisions> {
    match fs::read(paths.data_dir.join("reminders.json")) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Decisions::new()),
        Err(e) => Err(e),
    }
}

fn save(paths: &DaemonPaths, decisions: &Decisions) -> io::Result<()> {
    let tmp = paths.data_dir.join("reminders.tmp");
    fs::write(&tmp, serde_json::to_vec(decisions)?)?;
    fs::rename(tmp, paths.data_dir.join("reminders.json"))
}

/// Snooze this occurrence on this device, or dismiss it.
pub fn respond(paths: &DaemonPaths, key: String, minutes: Option<u32>) -> io::Result<()> {
    let mut decisions = read(paths)?;
    decisions.insert(key, minutes.map(|m| now() + i64::from(m) * 60));
    save(paths, &decisions)
}

fn collect(
    events: Vec<(Event, String)>,
    now: i64,
    zone: chrono_tz::Tz,
    previous: &Decisions,
) -> (Vec<Alert>, Decisions) {
    let mut due = Vec::new();
    let mut next = Decisions::new();
    for (Event { id, data: e }, calendar) in events {
        let Some(minutes) = e.reminder_minutes else {
            continue;
        };
        let instant = |t| {
            if let Some(date) = DateTime::from_timestamp(t, 0).filter(|_| e.is_all_day) {
                return tz::local_to_utc(date.naive_utc(), zone).timestamp();
            }
            t
        };
        let start = instant(e.start_at);
        if start.saturating_sub(minutes.saturating_mul(60)) > now {
            continue;
        }
        let key = format!("{}:{}:{}:{}", e.calendar.0, id.0, e.start_at, minutes);
        // Catch up after sleep, without replaying the entire sync history
        // on first run. Once presented, an alert never times out.
        let since = match previous.get(&key) {
            Some(value) => *value,
            None if instant(e.end_at) < now - CATCH_UP => continue,
            None => Some(now),
        };
        next.insert(key.clone(), since);
        if let Some(since) = since.filter(|t| *t <= now) {
            due.push(Alert {
                key,
                event: id.0,
                subject: e.subject,
                location: e.location,
                calendar,
                start,
                all_day: e.is_all_day,
                since,
            });
        }
    }
    (due, next)
}

/// Read live alarms, dropping cancelled and rescheduled occurrences. Only
/// the presenter commits first-ring times and removes obsolete decisions.
pub fn scan(paths: &DaemonPaths, present: bool) -> Result<Vec<Alert>, Box<dyn std::error::Error>> {
    let reader = Reader::open(&paths.store)?;
    let now = now();
    let previous = read(paths)?;
    // During normal polling, don't decode the entire calendar history.
    // A ringing or snoozed alarm can outlive its appointment.
    let cutoff = previous
        .values()
        .all(Option::is_none)
        .then_some(now - CATCH_UP);
    let (due, next) = collect(
        reader.reminder_events(now, cutoff)?,
        now,
        tz::local_zone(),
        &previous,
    );
    if present && previous != next {
        save(paths, &next)?;
    }
    Ok(due)
}

#[cfg(test)]
mod tests {
    use super::*;
    use familiar_store::{EventData, EventId, NewAccount, NewCalendar, Writer};

    #[test]
    fn background_and_desktop_share_decisions_and_only_one_can_present() {
        let dir = tempfile::tempdir().unwrap();
        let paths = DaemonPaths::at(dir.path());
        let owner = claim(&paths).unwrap().unwrap();
        assert!(claim(&paths).unwrap().is_none());
        let mut writer = Writer::open(&paths.store).unwrap();
        let now = now();
        writer
            .write(|tx| {
                let account = tx.upsert_account(&NewAccount {
                    key: "home".into(),
                    ..Default::default()
                })?;
                let calendar = tx.upsert_calendar(&NewCalendar {
                    account,
                    name: "Family".into(),
                    ..Default::default()
                })?;
                for (subject, offset, minutes) in [
                    ("at start", 0, Some(0)),
                    ("early", 600, Some(15)),
                    ("later", 600, Some(0)),
                    ("off", 0, None),
                    ("cancelled", 0, Some(0)),
                    ("declined", 0, Some(0)),
                    ("missed", -3600, Some(0)),
                    ("old", -86400, Some(0)),
                ] {
                    tx.upsert_event(
                        &EventData {
                            account,
                            calendar,
                            subject: subject.into(),
                            remote_id: subject.into(),
                            start_at: now + offset,
                            end_at: now + offset + 300,
                            reminder_minutes: minutes,
                            is_cancelled: subject == "cancelled",
                            response: (subject == "declined").then(|| "declined".into()),
                            ..Default::default()
                        },
                        1,
                    )?;
                }
                Ok(())
            })
            .unwrap();
        let probe = scan(&paths, false).unwrap();
        assert!(read(&paths).unwrap().is_empty());
        assert_eq!(
            probe.iter().map(|a| a.subject.as_str()).collect::<Vec<_>>(),
            ["missed", "at start", "early"]
        );
        let due = scan(&paths, true).unwrap();
        assert_eq!(due[0].calendar, "home · Family");
        respond(&paths, due[0].key.clone(), None).unwrap();
        respond(&paths, due[1].key.clone(), Some(5)).unwrap();
        drop(owner);
        assert!(claim(&paths).unwrap().is_some());
        assert_eq!(scan(&paths, false).unwrap(), due[2..]);
        let mut decisions = read(&paths).unwrap();
        let wake = decisions[&due[1].key].unwrap();
        assert!(wake >= now + 300);
        decisions.insert(due[1].key.clone(), Some(now));
        save(&paths, &decisions).unwrap();
        assert_eq!(scan(&paths, true).unwrap().len(), 2);
        writer
            .write(|tx| tx.delete_event(EventId(due[2].event)))
            .unwrap();
        assert_eq!(scan(&paths, true).unwrap().len(), 1);
        assert!(!read(&paths).unwrap().contains_key(&due[2].key));
    }

    #[test]
    fn floating_dates_ring_at_local_midnight_and_active_alerts_do_not_expire() {
        let event = Event {
            id: EventId(42),
            data: EventData {
                is_all_day: true,
                start_at: 0,
                end_at: 86400,
                reminder_minutes: Some(0),
                ..Default::default()
            },
        };
        let check = |at, decisions: &Decisions| {
            collect(
                vec![(event.clone(), String::new())],
                at,
                chrono_tz::Pacific::Auckland,
                decisions,
            )
        };
        let midnight = -12 * 3600;
        assert!(check(midnight - 1, &Decisions::new()).0.is_empty());
        let (due, saved) = check(midnight, &Decisions::new());
        assert_eq!(due.len(), 1);
        assert_eq!(check(200000, &saved).0, due);
    }
}
