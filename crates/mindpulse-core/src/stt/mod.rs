//! Speech-to-text sources.
//!
//! A source pushes [`TranscriptChunk`]s into a [`ChunkSink`] until it is done
//! or told to stop. What is actually implemented:
//!
//! | Source | State |
//! | --- | --- |
//! | [`SimulatedMeeting`] | Works offline, always available. |
//! | [`MicSource`] | Real capture through cpal behind the `audio` feature. It needs a [`Recognizer`] to produce text. |
//! | [`WhisperRsAdapter`] | A [`Recognizer`] over whisper.cpp behind the `whisper` feature. Disabled without the feature or a model file. |
//! | [`CloudSttAdapter`] | Interface only. Disabled without an API key and an injected [`HttpTransport`]. |

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use crate::chunk::TranscriptChunk;

mod cloud;
mod mic;
pub mod script;
mod simulated;
mod whisper;

pub use cloud::{CloudSttAdapter, HttpTransport};
pub use mic::MicSource;
pub use simulated::{Pace, SimulatedMeeting};
pub use whisper::WhisperRsAdapter;

/// Whether a source or recogniser can run in this build and environment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Availability {
    Ready,
    /// Not usable. The reason is written for end users.
    Disabled(String),
}

impl Availability {
    pub fn is_ready(&self) -> bool {
        matches!(self, Availability::Ready)
    }

    pub fn reason(&self) -> Option<&str> {
        match self {
            Availability::Ready => None,
            Availability::Disabled(reason) => Some(reason),
        }
    }
}

/// Why a source stopped with an error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SttError {
    /// The source cannot run; see [`Availability::Disabled`].
    Disabled(String),
    /// The audio device failed.
    Device(String),
    /// The recogniser failed.
    Recognizer(String),
}

impl fmt::Display for SttError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SttError::Disabled(reason) => write!(f, "source is disabled: {reason}"),
            SttError::Device(reason) => write!(f, "audio device error: {reason}"),
            SttError::Recognizer(reason) => write!(f, "recognizer error: {reason}"),
        }
    }
}

impl std::error::Error for SttError {}

/// Receives chunks from a source.
pub trait ChunkSink: Send {
    /// Deliver one chunk. Returns `false` when the receiver is gone and the
    /// source should stop.
    fn push(&mut self, chunk: TranscriptChunk) -> bool;
}

impl ChunkSink for mpsc::Sender<TranscriptChunk> {
    fn push(&mut self, chunk: TranscriptChunk) -> bool {
        self.send(chunk).is_ok()
    }
}

impl ChunkSink for Vec<TranscriptChunk> {
    fn push(&mut self, chunk: TranscriptChunk) -> bool {
        Vec::push(self, chunk);
        true
    }
}

/// Pause and stop switches shared between a session and its source.
#[derive(Debug, Default)]
pub struct Control {
    paused: AtomicBool,
    stopped: AtomicBool,
}

impl Control {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
    }

    pub fn resume(&self) {
        self.paused.store(false, Ordering::SeqCst);
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// Sleep for `duration` of *unpaused* time. Returns `false` if stopped.
    pub fn sleep(&self, duration: Duration) -> bool {
        const SLICE: Duration = Duration::from_millis(15);
        let mut left = duration;
        loop {
            if self.is_stopped() {
                return false;
            }
            if self.is_paused() {
                std::thread::sleep(SLICE);
                continue;
            }
            if left.is_zero() {
                return true;
            }
            let step = left.min(SLICE);
            std::thread::sleep(step);
            left -= step;
        }
    }
}

/// A stream of transcript chunks.
pub trait SttSource: Send {
    /// Short stable identifier, e.g. `"simulated"`.
    fn id(&self) -> &'static str;

    /// Whether [`SttSource::run`] can work right now.
    fn availability(&self) -> Availability;

    /// Push chunks into `sink` until the stream ends, the sink closes, or
    /// `control` is stopped. Blocks the calling thread.
    fn run(&mut self, sink: &mut dyn ChunkSink, control: &Control) -> Result<(), SttError>;
}

/// Turns a buffer of mono PCM audio into text.
pub trait Recognizer: Send {
    fn id(&self) -> &'static str;

    fn availability(&self) -> Availability;

    /// Transcribe mono `f32` samples. Returns the text and a confidence in
    /// `[0, 1]`, or `None` when nothing was recognised.
    fn transcribe(&mut self, samples: &[f32], sample_rate: u32) -> Result<Option<(String, f32)>, SttError>;
}
