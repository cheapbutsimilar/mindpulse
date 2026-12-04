//! Connects an [`SttSource`] to a [`GraphEngine`].
//!
//! Two threads and two `mpsc` channels:
//!
//! ```text
//! source thread --TranscriptChunk--> engine thread --Frame--> caller
//! ```
//!
//! The caller (a Tauri command, an example, a test) only sees [`Frame`]s.
//!
//! The engine thread also keeps the meeting clock running while the source is
//! silent: when no chunk arrives for [`DEFAULT_TICK`], it calls
//! [`GraphEngine::tick`] with the time of the last chunk plus the unpaused
//! wall time since. Events from such a tick travel in a frame without a chunk.

use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::chunk::TranscriptChunk;
use crate::graph::{EngineConfig, GraphEngine, GraphEvent, GraphSnapshot};
use crate::stt::{Control, SttError, SttSource};

/// How often the engine clock advances while the source is silent.
pub const DEFAULT_TICK: Duration = Duration::from_millis(500);

/// One chunk and the graph events it caused.
///
/// `chunk` is `None` (JSON `null`) for events that came from the clock alone:
/// decay and pruning during silence.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub chunk: Option<TranscriptChunk>,
    pub events: Vec<GraphEvent>,
}

/// Meeting time during silence: the time of the last chunk plus the unpaused
/// wall time since it arrived.
#[derive(Debug, Default)]
struct SilenceClock {
    last_chunk_ms: Option<u64>,
    idle: Duration,
}

impl SilenceClock {
    fn on_chunk(&mut self, t_ms: u64) {
        self.last_chunk_ms = Some(t_ms);
        self.idle = Duration::ZERO;
    }

    /// Account for `elapsed` wall time. Returns the meeting time to tick the
    /// engine with, or `None` while paused or before the first chunk.
    fn on_silence(&mut self, elapsed: Duration, paused: bool) -> Option<u64> {
        if paused {
            return None;
        }
        let base = self.last_chunk_ms?;
        self.idle += elapsed;
        Some(base + self.idle.as_millis() as u64)
    }
}

/// Run a whole source synchronously and collect its frames.
///
/// Meant for sources that end on their own, such as an instant
/// [`crate::stt::SimulatedMeeting`].
pub fn collect_frames(source: &mut dyn SttSource, cfg: EngineConfig) -> Result<Vec<Frame>, SttError> {
    let mut chunks: Vec<TranscriptChunk> = Vec::new();
    source.run(&mut chunks, &Control::new())?;
    let mut engine = GraphEngine::new(cfg);
    Ok(chunks
        .into_iter()
        .map(|chunk| {
            let events = engine.ingest(&chunk);
            Frame {
                chunk: Some(chunk),
                events,
            }
        })
        .collect())
}

/// A running pipeline.
pub struct Session {
    control: Arc<Control>,
    engine: Arc<Mutex<GraphEngine>>,
    source: Option<JoinHandle<Result<(), SttError>>>,
    worker: Option<JoinHandle<()>>,
}

impl Session {
    /// Start `source` on its own thread and return the frame stream.
    ///
    /// The receiver closes when the source ends or the session is stopped.
    pub fn spawn(source: Box<dyn SttSource>, cfg: EngineConfig) -> (Session, mpsc::Receiver<Frame>) {
        Self::spawn_with_tick(source, cfg, DEFAULT_TICK)
    }

    /// Like [`Session::spawn`], with a chosen silence tick.
    pub fn spawn_with_tick(
        mut source: Box<dyn SttSource>,
        cfg: EngineConfig,
        tick: Duration,
    ) -> (Session, mpsc::Receiver<Frame>) {
        let control = Arc::new(Control::new());
        let engine = Arc::new(Mutex::new(GraphEngine::new(cfg)));
        let (chunk_tx, chunk_rx) = mpsc::channel::<TranscriptChunk>();
        let (frame_tx, frame_rx) = mpsc::channel::<Frame>();

        let source_control = Arc::clone(&control);
        let source_thread = thread::spawn(move || {
            let mut sink = chunk_tx;
            source.run(&mut sink, &source_control)
        });

        let worker_engine = Arc::clone(&engine);
        let worker_control = Arc::clone(&control);
        let worker = thread::spawn(move || {
            let mut clock = SilenceClock::default();
            let mut last_wake = Instant::now();
            loop {
                let received = chunk_rx.recv_timeout(tick);
                let elapsed = last_wake.elapsed();
                last_wake = Instant::now();
                if worker_control.is_stopped() {
                    break;
                }
                let frame = match received {
                    Ok(chunk) => {
                        clock.on_chunk(chunk.t_ms);
                        let events = worker_engine.lock().expect("engine lock").ingest(&chunk);
                        Frame {
                            chunk: Some(chunk),
                            events,
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        let Some(t_ms) = clock.on_silence(elapsed, worker_control.is_paused()) else {
                            continue;
                        };
                        let events = worker_engine.lock().expect("engine lock").tick(t_ms);
                        if events.is_empty() {
                            continue;
                        }
                        Frame { chunk: None, events }
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                };
                if frame_tx.send(frame).is_err() {
                    break;
                }
            }
        });

        let session = Session {
            control,
            engine,
            source: Some(source_thread),
            worker: Some(worker),
        };
        (session, frame_rx)
    }

    pub fn pause(&self) {
        self.control.pause();
    }

    pub fn resume(&self) {
        self.control.resume();
    }

    pub fn is_paused(&self) -> bool {
        self.control.is_paused()
    }

    /// The graph as of the last processed chunk or silence tick.
    pub fn snapshot(&self) -> GraphSnapshot {
        self.engine.lock().expect("engine lock").snapshot()
    }

    /// Stop both threads and return the source's result.
    pub fn stop(mut self) -> Result<(), SttError> {
        self.shutdown()
    }

    fn shutdown(&mut self) -> Result<(), SttError> {
        self.control.stop();
        let result = match self.source.take() {
            Some(handle) => handle
                .join()
                .unwrap_or_else(|_| Err(SttError::Device("source thread panicked".into()))),
            None => Ok(()),
        };
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        result
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_clock_waits_for_the_first_chunk() {
        let mut clock = SilenceClock::default();
        assert_eq!(clock.on_silence(Duration::from_secs(3), false), None);
    }

    #[test]
    fn silence_clock_adds_unpaused_time_to_the_last_chunk() {
        let mut clock = SilenceClock::default();
        clock.on_chunk(10_000);
        assert_eq!(clock.on_silence(Duration::from_millis(500), false), Some(10_500));
        assert_eq!(clock.on_silence(Duration::from_millis(500), true), None);
        assert_eq!(clock.on_silence(Duration::from_millis(500), false), Some(11_000));
        clock.on_chunk(20_000);
        assert_eq!(clock.on_silence(Duration::from_millis(250), false), Some(20_250));
    }
}
