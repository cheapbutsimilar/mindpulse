//! Write the whole built-in meeting as JSON frames.
//!
//! The web preview (no Tauri shell) replays this file, so the browser shows
//! exactly what the Rust engine produced.
//!
//! ```text
//! cargo run -p mindpulse-core --example export_session -- src/fixtures/demo-session.json
//! ```

use mindpulse_core::session::collect_frames;
use mindpulse_core::stt::{Pace, SimulatedMeeting};
use mindpulse_core::EngineConfig;

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("usage: export_session <output.json>");
    let mut source = SimulatedMeeting::default().with_pace(Pace::Instant);
    let frames = collect_frames(&mut source, EngineConfig::default()).expect("simulated source never fails");
    let json = serde_json::to_string(&frames).expect("frames serialise");
    std::fs::write(&path, json + "\n").expect("write output file");
    println!("wrote {} frames to {path}", frames.len());
}
