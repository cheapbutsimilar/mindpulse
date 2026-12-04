//! The unit of transcript that every STT source produces.

use serde::{Deserialize, Serialize};

/// One streamed piece of recognised speech.
///
/// Serialised as `{ "id", "t_ms", "speaker", "text", "confidence" }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptChunk {
    /// Monotonic id within a session, starting at 1.
    pub id: u64,
    /// Milliseconds since the start of the meeting.
    pub t_ms: u64,
    /// Speaker label. Sources without diarisation use a fixed label.
    pub speaker: String,
    /// Recognised text for this chunk.
    pub text: String,
    /// Recogniser confidence in `[0, 1]`.
    pub confidence: f32,
}
