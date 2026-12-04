//! Tauri adapter. All logic lives in `mindpulse-core`; this file only maps
//! commands and events.
//!
//! Commands: `session_start`, `session_pause`, `session_resume`,
//! `session_stop`, `session_snapshot`, `stt_sources`.
//! Events: `mindpulse://frame`, `mindpulse://status`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use mindpulse_core::stt::{CloudSttAdapter, MicSource, Recognizer, SimulatedMeeting, WhisperRsAdapter};
use mindpulse_core::{Availability, EngineConfig, Frame, GraphSnapshot, Session, SttSource};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

const FRAME_EVENT: &str = "mindpulse://frame";
const STATUS_EVENT: &str = "mindpulse://status";

/// Path of the Whisper model, if the user configured one.
const WHISPER_MODEL_ENV: &str = "MINDPULSE_WHISPER_MODEL";
const CLOUD_ENDPOINT_ENV: &str = "MINDPULSE_STT_ENDPOINT";
const CLOUD_KEY_ENV: &str = "MINDPULSE_STT_API_KEY";

#[derive(Default)]
struct AppState {
    session: Mutex<Option<Session>>,
    /// Id of the latest run. Frames of older runs are dropped by the UI.
    run_id: Arc<AtomicU64>,
}

#[derive(Clone, Serialize)]
struct FramePayload {
    run_id: u64,
    frame: Frame,
}

#[derive(Clone, Serialize)]
struct StatusPayload {
    run_id: u64,
    status: &'static str,
}

/// One row of the "other input sources" list in the UI.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SourceInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub available: bool,
    pub reason: Option<String>,
}

impl SourceInfo {
    fn new(id: &'static str, name: &'static str, availability: Availability) -> Self {
        Self {
            id,
            name,
            available: availability.is_ready(),
            reason: availability.reason().map(str::to_string),
        }
    }
}

fn whisper_adapter() -> WhisperRsAdapter {
    let path = std::env::var(WHISPER_MODEL_ENV).unwrap_or_else(|_| "models/ggml-base.bin".into());
    WhisperRsAdapter::new(path)
}

fn cloud_adapter() -> CloudSttAdapter {
    let endpoint = std::env::var(CLOUD_ENDPOINT_ENV).unwrap_or_default();
    // No HTTP transport is linked into the app, so this stays disabled even
    // with a key. The reason shown to the user says which part is missing.
    CloudSttAdapter::new(endpoint).with_api_key(std::env::var(CLOUD_KEY_ENV).unwrap_or_default())
}

/// Every source the app knows about and whether it can run right now.
pub fn source_infos() -> Vec<SourceInfo> {
    let mic = MicSource::new().with_recognizer(Box::new(whisper_adapter()));
    vec![
        SourceInfo::new(
            "simulated",
            "시뮬레이터(내장 회의)",
            SimulatedMeeting::default().availability(),
        ),
        SourceInfo::new("mic", "마이크", mic.availability()),
        SourceInfo::new("whisper", "로컬 STT(Whisper)", whisper_adapter().availability()),
        SourceInfo::new("cloud", "클라우드 STT", cloud_adapter().availability()),
    ]
}

/// Start the built-in meeting from the beginning. Returns the new run id.
#[tauri::command]
fn session_start(app: AppHandle, state: State<'_, AppState>) -> u64 {
    let mut slot = state.session.lock().expect("session lock");
    // Dropping the previous session stops and joins its threads.
    slot.take();

    let run_id = state.run_id.fetch_add(1, Ordering::SeqCst) + 1;
    let (session, frames) = Session::spawn(Box::new(SimulatedMeeting::default()), EngineConfig::default());
    *slot = Some(session);

    let latest = Arc::clone(&state.run_id);
    std::thread::spawn(move || {
        for frame in frames {
            if latest.load(Ordering::SeqCst) != run_id {
                return;
            }
            let _ = app.emit(FRAME_EVENT, FramePayload { run_id, frame });
        }
        // The stream closed. Unless a newer run replaced this one, the
        // meeting has ended.
        if latest.load(Ordering::SeqCst) == run_id {
            let _ = app.emit(
                STATUS_EVENT,
                StatusPayload {
                    run_id,
                    status: "ended",
                },
            );
        }
    });
    run_id
}

#[tauri::command]
fn session_pause(state: State<'_, AppState>) {
    if let Some(session) = state.session.lock().expect("session lock").as_ref() {
        session.pause();
    }
}

#[tauri::command]
fn session_resume(state: State<'_, AppState>) {
    if let Some(session) = state.session.lock().expect("session lock").as_ref() {
        session.resume();
    }
}

#[tauri::command]
fn session_stop(state: State<'_, AppState>) {
    // Bump the run id first so the forwarding thread reports nothing more.
    state.run_id.fetch_add(1, Ordering::SeqCst);
    state.session.lock().expect("session lock").take();
}

/// The current graph, for a window that opens in the middle of a meeting.
#[tauri::command]
fn session_snapshot(state: State<'_, AppState>) -> Option<GraphSnapshot> {
    state
        .session
        .lock()
        .expect("session lock")
        .as_ref()
        .map(Session::snapshot)
}

#[tauri::command]
fn stt_sources() -> Vec<SourceInfo> {
    source_infos()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            session_start,
            session_pause,
            session_resume,
            session_stop,
            session_snapshot,
            stt_sources
        ])
        .run(tauri::generate_context!())
        .expect("error while running MindPulse");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simulator_is_always_available_and_listed_first() {
        let sources = source_infos();
        let ids: Vec<&str> = sources.iter().map(|s| s.id).collect();
        assert_eq!(ids, ["simulated", "mic", "whisper", "cloud"]);
        assert!(sources[0].available);
        assert_eq!(sources[0].reason, None);
    }

    #[test]
    fn default_build_reports_the_other_sources_as_disabled_with_a_reason() {
        if cfg!(any(feature = "audio", feature = "whisper")) {
            return;
        }
        for source in &source_infos()[1..] {
            assert!(!source.available, "{} should be disabled", source.id);
            assert!(source.reason.as_deref().is_some_and(|r| !r.is_empty()));
        }
    }
}
