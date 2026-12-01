// SPDX-License-Identifier: MIT OR Apache-2.0
//! `fam cal list` and `fam cal calendars` (WP 1.11), end to end: the mock's
//! calendars synced into a store, then read by the `fam` binary.

use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use familiar_mock_graph::MockGraph;
use familiar_provider_graph::{
    CalendarApi, CalendarSync, ClientOptions, GraphClient, Priority, StaticToken,
};
use familiar_store::{NewAccount, Writer};
use serde_json::Value;

fn fam(data: &Path, args: &[&str]) -> (i32, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_fam"))
        .args(args)
        .env("FAMILIAR_DATA_DIR", data)
        .env("FAMILIAR_CONFIG", data.join("config.toml"))
        .output()
        .expect("run fam");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

const CONFIG: &str = r#"
version = 1

[accounts.hotmail]
email = "pat@example.com"
tenant = "consumers"

[calendar.purposes]
family = { account = "hotmail", calendar = "Family Room" }
"#;

/// Syncs the mock's small mailbox calendars into `<data>/store` for a
/// window from 1 November 2026 to 1 February 2027.
fn sync_store(data: &Path) {
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let mock = MockGraph::start().await.unwrap();
        // A four-day all-day event: 9 to 12 November.
        let day = |d: u32| {
            chrono::TimeZone::with_ymd_and_hms(&chrono::Utc, 2026, 11, d, 0, 0, 0).unwrap()
        };
        let mut camp = familiar_mock_graph::Event::new("School camp", day(9), day(13));
        camp.calendar_id = "cal-family".into();
        camp.is_all_day = true;
        mock.mailbox("default").add_event(camp).unwrap();
        let client = GraphClient::new(
            ClientOptions::with_base(mock.base_url()),
            Arc::new(StaticToken("test-token".into())),
        )
        .unwrap();
        let mut w = Writer::open(&data.join("store")).unwrap();
        let acc = w
            .write(|tx| {
                tx.upsert_account(&NewAccount {
                    key: "hotmail".into(),
                    email: "pat@example.com".into(),
                    ..Default::default()
                })
            })
            .unwrap();
        let sync = CalendarSync::new(CalendarApi::new(client), acc);
        sync.sync_calendars(&mut w, Priority::User).await.unwrap();
        let window = (1_793_491_200, 1_801_440_000); // 2026-11-01 .. 2027-02-01 UTC
        for cal in ["cal-default", "cal-family"] {
            sync.sync_events(&mut w, cal, window, Priority::User)
                .await
                .unwrap();
        }
    });
}

#[test]
fn search_combines_calendar_dates_attachments_and_source_email() {
    use familiar_store::{EventData, NewCalendar, NewFolder, NewMessage};

    let dir = tempfile::tempdir().unwrap();
    let mut w = Writer::open(&dir.path().join("store")).unwrap();
    let calendar = w
        .write(|tx| {
            let account = tx.upsert_account(&NewAccount {
                key: "work".into(),
                ..Default::default()
            })?;
            let calendar = tx.upsert_calendar(&NewCalendar {
                account,
                remote_id: "work".into(),
                ..Default::default()
            })?;
            let folder = tx.upsert_folder(&NewFolder {
                account,
                ..Default::default()
            })?;
            let mail = tx.upsert_message(&NewMessage {
                account,
                folder,
                ..Default::default()
            })?;
            tx.link_event_mail(calendar, "series", mail)?;
            for (id, linked, attached) in [
                ("both", true, true),
                ("email", true, false),
                ("file", false, true),
            ] {
                tx.upsert_event(
                    &EventData {
                        account,
                        calendar,
                        remote_id: id.into(),
                        subject: id.into(),
                        series_master_id: linked.then(|| "series".into()),
                        has_attachments: attached,
                        preview: "Tūī survey".into(),
                        is_all_day: true,
                        start_at: 86400,
                        end_at: 3 * 86400,
                        ..Default::default()
                    },
                    1,
                )?;
            }
            Ok(calendar)
        })
        .unwrap();
    let search = |filters: &[&str]| {
        let mut args = vec!["cal", "search", "--json", "--tz", "Pacific/Auckland"];
        args.extend_from_slice(filters);
        let (code, out, err) = fam(dir.path(), &args);
        assert_eq!(code, 0, "{err}");
        serde_json::from_str::<Vec<Value>>(&out)
            .unwrap()
            .into_iter()
            .map(|v| v["subject"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(search(&["--linked-email"]), ["both", "email"]);
    assert_eq!(search(&["--attachments"]), ["both", "file"]);
    assert_eq!(
        search(&[
            "--query",
            "TŪĪ",
            "--linked-email",
            "--attachments",
            "--calendars",
            &calendar.0.to_string(),
            "--from",
            "1970-01-03",
            "--to",
            "1970-01-03"
        ]),
        ["both"]
    );
    assert!(search(&["--from", "1970-01-04"]).is_empty());
    assert!(search(&["--to", "1970-01-01"]).is_empty());
    assert!(search(&["--calendars", "999"]).is_empty());
}

#[test]
fn family_room_lists_in_auckland_time() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    std::fs::write(data.join("config.toml"), CONFIG).unwrap();

    // No store yet.
    let (code, _, err) = fam(data, &["cal", "list", "--json"]);
    assert_eq!(code, 6, "{err}");

    sync_store(data);

    // By purpose, a fortnight from 5 November, in New Zealand time given by
    // its Windows name.
    let (code, out, err) = fam(
        data,
        &[
            "cal",
            "list",
            "--calendar",
            "family",
            "--from",
            "2026-11-05",
            "--days",
            "14",
            "--tz",
            "New Zealand Standard Time",
            "--json",
        ],
    );
    assert_eq!(code, 0, "{err}");
    let v: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(v["time_zone"], "Pacific/Auckland");
    assert_eq!(v["calendars"], serde_json::json!(["hotmail/Family Room"]));
    assert_eq!(v["from"], "2026-11-05T00:00:00+13:00");
    let evs = v["events"].as_array().unwrap();
    assert_eq!(evs.len(), 3, "{out}");
    // 04:00 UTC is 17:00 NZDT. The occurrences' subject and location come
    // from their series master: delta gives occurrences only their times.
    assert_eq!(evs[0]["subject"], "Junior practice");
    assert_eq!(evs[0]["location"], "Club grounds");
    assert_eq!(evs[0]["start"], "2026-11-05T17:00:00+13:00");
    assert_eq!(evs[0]["end"], "2026-11-05T18:00:00+13:00");
    assert_eq!(evs[0]["recurring"], true);
    assert_eq!(evs[1]["subject"], "School camp");
    assert_eq!(evs[1]["start"], "2026-11-09");
    assert_eq!(evs[1]["end"], "2026-11-13");
    assert_eq!(evs[2]["start"], "2026-11-12T17:00:00+13:00");

    // Details use the same local ID and preserve floating all-day dates.
    let camp_id = evs[1]["id"].to_string();
    let (code, out, err) = fam(data, &["cal", "show", &camp_id, "--json"]);
    assert_eq!(code, 0, "{err}");
    let detail: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(detail["event"], evs[1]);
    assert_eq!(detail["can_edit"], true);
    assert_eq!(detail["can_act_on_series"], false);
    assert!(detail["attendees"].is_array());
    let (code, _, err) = fam(data, &["cal", "show", "999999", "--json"]);
    assert_eq!(code, 6, "{err}");

    // As text, the camp shows on each of its days, before timed events.
    let (_, out, _) = fam(
        data,
        &[
            "cal",
            "list",
            "--calendar",
            "family",
            "--from",
            "2026-11-05",
            "--days",
            "14",
            "--tz",
            "Pacific/Auckland",
        ],
    );
    for d in ["Mon 9 Nov", "Tue 10 Nov", "Wed 11 Nov"] {
        assert!(out.contains(d), "{d}: {out}");
    }
    assert!(
        out.contains("Thu 12 Nov 2026\n  all day      School camp (day 4 of 4)\n  17:00-18:00  Junior practice @ Club grounds\n"),
        "{out}"
    );
    assert!(!out.contains("Fri 13 Nov"), "{out}");
    assert!(v.get("warnings").is_none(), "{out}");

    // By name, case-insensitive; the all-day holiday keeps its date.
    let (code, out, err) = fam(
        data,
        &[
            "cal",
            "list",
            "--calendar",
            "family room",
            "--from",
            "2026-12-18",
            "--days",
            "1",
            "--tz",
            "Pacific/Auckland",
            "--json",
        ],
    );
    assert_eq!(code, 0, "{err}");
    let v: Value = serde_json::from_str(&out).unwrap();
    let evs = v["events"].as_array().unwrap();
    assert_eq!(evs.len(), 1, "{out}");
    assert_eq!(evs[0]["subject"], "School holidays");
    assert_eq!(evs[0]["all_day"], true);
    assert_eq!(evs[0]["start"], "2026-12-18");
    assert_eq!(evs[0]["end"], "2026-12-19");
    // ... and doesn't spill into the next day.
    let (_, out, _) = fam(
        data,
        &[
            "cal",
            "list",
            "--calendar",
            "family room",
            "--from",
            "2026-12-19",
            "--days",
            "1",
            "--tz",
            "Pacific/Auckland",
            "--json",
        ],
    );
    let v: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(v["events"], serde_json::json!([]), "{out}");

    // Every calendar, as text, in UTC.
    let (code, out, err) = fam(
        data,
        &[
            "cal",
            "list",
            "--from",
            "2026-11-09",
            "--days",
            "2",
            "--tz",
            "UTC",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("Tue 10 Nov 2026"), "{out}");
    assert!(
        out.contains("06:00-07:30  Committee meeting @ Clubrooms"),
        "{out}"
    );
    assert!(out.contains("Times in UTC."), "{out}");

    // Outside the synced window: a note.
    let (_, out, _) = fam(
        data,
        &[
            "cal",
            "list",
            "--calendar",
            "family",
            "--from",
            "2027-03-01",
            "--json",
        ],
    );
    let v: Value = serde_json::from_str(&out).unwrap();
    assert!(
        v["warnings"][0].as_str().unwrap().contains("not synced"),
        "{out}"
    );

    // Unknown calendar and bad input.
    let (code, _, err) = fam(data, &["cal", "list", "--calendar", "Work"]);
    assert_eq!(code, 6, "{err}");
    assert!(err.contains("Family Room"), "{err}");
    let (code, _, _) = fam(data, &["cal", "list", "--tz", "Mars/Olympus"]);
    assert_eq!(code, 2);
    let (code, _, _) = fam(data, &["cal", "list", "--from", "someday"]);
    assert_eq!(code, 2);

    // The calendar list.
    let (code, out, err) = fam(data, &["cal", "calendars", "--json"]);
    assert_eq!(code, 0, "{err}");
    let v: Value = serde_json::from_str(&out).unwrap();
    let cals = v["calendars"].as_array().unwrap();
    assert_eq!(cals.len(), 2);
    assert_eq!(cals[0]["name"], "Calendar");
    assert_eq!(cals[0]["is_default"], true);
    assert_eq!(cals[1]["name"], "Family Room");
    assert_eq!(cals[1]["purposes"], serde_json::json!(["family"]));
    assert_eq!(cals[1]["events"], 4);
    assert_eq!(cals[1]["synced_from"], "2026-11-01");
}
