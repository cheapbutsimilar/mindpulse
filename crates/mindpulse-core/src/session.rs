//! Connects an [`SttSource`] to a [`GraphEngine`].
//!
//! Two threads and two `mpsc` channels:
//!
//! ```text
//! source thread --TranscriptChunk--> engine thread --Frame--> caller
//! ```
//!
//! The caller (a Tauri command, an example, a test) only sees [`Frame`]s.

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use serde::{Deserialize, Serialize};

use crate::chunk::TranscriptChunk;
use crate::graph::{EngineConfig, GraphEngine, GraphEvent, GraphSnapshot};
use crate::stt::{Control, SttError, SttSource};

/// One chunk and the graph events it caused.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub chunk: TranscriptChunk,
    pub events: Vec<GraphEvent>,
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
            Frame { chunk, events }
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
    pub fn spawn(mut source: Box<dyn SttSource>, cfg: EngineConfig) -> (Session, mpsc::Receiver<Frame>) {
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
            for chunk in chunk_rx {
                if worker_control.is_stopped() {
                    break;
                }
                let events = worker_engine.lock().expect("engine lock").ingest(&chunk);
                if frame_tx.send(Frame { chunk, events }).is_err() {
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

    /// The graph as of the last processed chunk.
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
