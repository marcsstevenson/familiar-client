// SPDX-License-Identifier: MIT OR Apache-2.0
//! A single, always-on-top window. Keep timing outside the webview so
//! background throttling and minimising the inbox can't silence an alarm.
use familiar_core::{
    daemon::DaemonPaths,
    reminders::{self, Alert},
};
use std::{
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, UserAttentionType, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
pub(crate) struct State {
    alerts: Mutex<Vec<Alert>>,
    worker: OnceLock<thread::Thread>,
    pub(crate) unread: AtomicU32,
    pub(crate) active: AtomicBool,
}

#[tauri::command]
pub(crate) async fn current_reminders(
    state: tauri::State<'_, State>,
) -> Result<Vec<Alert>, String> {
    Ok(state.alerts.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub(crate) async fn answer_reminder(
    state: tauri::State<'_, State>,
    key: String,
    minutes: Option<u32>,
) -> Result<(), String> {
    let paths = DaemonPaths::resolve().map_err(|e| e.message)?;
    let mut alerts = state.alerts.lock().map_err(|e| e.to_string())?;
    if let Some(index) = alerts.iter().position(|a| a.key == key) {
        reminders::respond(&paths, key, minutes).map_err(|e| e.to_string())?;
        alerts.remove(index);
        if let Some(worker) = state.worker.get() {
            worker.unpark();
        }
    }
    Ok(())
}

pub(crate) fn start(app: AppHandle, standalone: bool) {
    thread::spawn(move || {
        if let Err(e) = watch(&app, standalone) {
            eprintln!("familiar: calendar reminders: {e}");
        }
        if standalone {
            app.exit(0);
        }
    });
}

fn watch(app: &AppHandle, standalone: bool) -> Result<(), Box<dyn std::error::Error>> {
    let paths = DaemonPaths::resolve().map_err(|e| e.message)?;
    std::fs::create_dir_all(&paths.data_dir)?;
    let _lock = loop {
        if let Some(file) = reminders::claim(&paths)? {
            break file;
        }
        if standalone {
            return Ok(());
        }
        thread::sleep(Duration::from_secs(3));
    };
    let state = app.state::<State>();
    let _ = state.worker.set(thread::current());
    let mut previous: Vec<Alert> = vec![];
    let mut last_ring = 0;
    loop {
        let mut alerts = state.alerts.lock().unwrap();
        match reminders::scan(&paths, true) {
            Ok(due) => *alerts = due,
            Err(e) => {
                drop(alerts);
                eprintln!("familiar: checking reminders: {e}");
                thread::park_timeout(Duration::from_secs(5));
                continue;
            }
        }
        let due = alerts.clone();
        drop(alerts);
        if due.is_empty() {
            // Clear the overlay while its owner still exists, including
            // when the reminders window is the only window in the process.
            if state.active.swap(false, Ordering::Relaxed) {
                crate::update_badge(app);
            }
            if let Some(window) = app.get_webview_window("reminders") {
                window.destroy()?;
            }
            if standalone {
                return Ok(());
            }
        } else {
            let window = match app.get_webview_window("reminders") {
                Some(window) => window,
                None => {
                    let window = WebviewWindowBuilder::new(
                        app,
                        "reminders",
                        WebviewUrl::App("index.html#reminders".into()),
                    )
                    .title("Familiar reminders")
                    .always_on_top(true)
                    .minimizable(false)
                    .closable(false)
                    .focused(false)
                    .decorations(false)
                    .center()
                    .inner_size(510., if due.len() > 1 { 500. } else { 300. })
                    .min_inner_size(460., 260.)
                    .build()?;
                    state.active.store(true, Ordering::Relaxed);
                    crate::update_badge(app);
                    window
                }
            };
            if due != previous {
                let _ = window.emit("reminders_changed", ());
            }
            let now = reminders::now();
            let new = due.iter().any(|a| !previous.iter().any(|p| p.key == a.key));
            let since = due.iter().map(|a| a.since).min().unwrap();
            if new || ring_due(now, since, last_ring) {
                last_ring = now;
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.request_user_attention(Some(UserAttentionType::Critical));
                chime(now - since);
            }
        }
        previous = due;
        thread::park_timeout(Duration::from_secs(3));
    }
}

fn ring_due(now: i64, since: i64, last: i64) -> bool {
    let interval = match now - since {
        ..30 => 30,
        30..60 => 20,
        _ => 15,
    };
    now < last || now - last >= interval
}

#[test]
fn escalates_and_keeps_ringing_until_answered() {
    assert!(!ring_due(29, 0, 0));
    assert!(ring_due(30, 0, 0));
    assert!(!ring_due(49, 0, 30));
    assert!(ring_due(50, 0, 30));
    assert!(ring_due(65, 0, 50));
    assert!(ring_due(7215, 0, 7200));
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn chime(age: i64) {
    use windows::Win32::{
        System::Diagnostics::Debug::MessageBeep,
        UI::WindowsAndMessaging::{MB_ICONERROR, MB_ICONINFORMATION, MB_ICONWARNING},
    };
    let sound = match age {
        ..30 => MB_ICONINFORMATION,
        30..60 => MB_ICONWARNING,
        _ => MB_ICONERROR,
    };
    // MessageBeep takes only a system sound identifier. Windows honours
    // the user's sound scheme and volume.
    unsafe {
        let _ = MessageBeep(sound);
    }
}

#[cfg(not(windows))]
fn chime(age: i64) {
    #[cfg(target_os = "macos")]
    let (program, args) = (
        "afplay",
        vec![if age < 30 {
            "/System/Library/Sounds/Glass.aiff"
        } else {
            "/System/Library/Sounds/Sosumi.aiff"
        }],
    );
    #[cfg(not(target_os = "macos"))]
    let (program, args) = (
        "canberra-gtk-play",
        vec![
            "-i",
            if age < 30 {
                "message"
            } else {
                "dialog-warning"
            },
        ],
    );
    thread::spawn(move || {
        let _ = std::process::Command::new(program).args(args).status();
    });
}

#[cfg(windows)]
impl State {
    pub(crate) fn overlay(&self) -> Option<tauri::image::Image<'static>> {
        if self.active.load(Ordering::Relaxed) {
            return Some(badge());
        }
        // 32x32 raw RGBA rendered from icons/unread-overlay.svg.
        (self.unread.load(Ordering::Relaxed) > 0).then(|| {
            tauri::image::Image::new(include_bytes!("../icons/unread-overlay.rgba"), 32, 32)
        })
    }
}

#[cfg(all(test, windows))]
#[test]
fn ending_an_alert_restores_the_latest_mail_badge() {
    let state = State::default();
    for (before, after) in [(0, 3), (3, 0)] {
        state.unread.store(before, Ordering::Relaxed);
        state.active.store(true, Ordering::Relaxed);
        state.unread.store(after, Ordering::Relaxed);
        assert_eq!(state.overlay().unwrap().rgba(), badge().rgba());
        state.active.store(false, Ordering::Relaxed);
        assert_eq!(
            state.overlay().as_ref().map(|icon| icon.rgba()),
            (after > 0).then_some(include_bytes!("../icons/unread-overlay.rgba").as_slice())
        );
    }
}

#[cfg(windows)]
fn badge() -> tauri::image::Image<'static> {
    // A white exclamation mark on a red disc, legible at taskbar size.
    let mut pixels = Vec::with_capacity(32 * 32 * 4);
    for y in 0..32i32 {
        for x in 0..32i32 {
            let r = (2 * x - 31).pow(2) + (2 * y - 31).pow(2);
            let mark = (13..19).contains(&x) && matches!(y, 6..=18 | 21..=25);
            pixels.extend_from_slice(if r > 1024 {
                &[0, 0, 0, 0]
            } else if mark || r > 840 {
                &[255, 255, 255, 255]
            } else {
                &[210, 24, 40, 255]
            });
        }
    }
    tauri::image::Image::new_owned(pixels, 32, 32)
}
