//! A built-in meeting that needs no network, microphone or model.

use std::time::Duration;

use super::script::{Utterance, SCRIPT};
use super::{Availability, ChunkSink, Control, SttError, SttSource};
use crate::chunk::TranscriptChunk;

/// How fast [`SimulatedMeeting::run`] plays the schedule.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Pace {
    /// Wait between chunks. `1.0` is real time, `2.0` is twice as fast.
    Realtime(f32),
    /// Emit everything at once. Used by tests and exports.
    Instant,
}

/// Streams a scripted Korean product meeting.
///
/// The schedule is a pure function of the seed: chunk boundaries, gaps of
/// 200–600 ms and confidences all come from one small PRNG, so two meetings
/// with the same seed are identical on every platform.
#[derive(Debug, Clone)]
pub struct SimulatedMeeting {
    seed: u64,
    pace: Pace,
}

impl Default for SimulatedMeeting {
    fn default() -> Self {
        Self::new(Self::DEFAULT_SEED)
    }
}

impl SimulatedMeeting {
    pub const DEFAULT_SEED: u64 = 7;

    pub fn new(seed: u64) -> Self {
        Self {
            seed,
            pace: Pace::Realtime(1.0),
        }
    }

    pub fn with_pace(mut self, pace: Pace) -> Self {
        self.pace = pace;
        self
    }

    /// Every chunk of the meeting with its timestamp.
    pub fn schedule(&self) -> Vec<TranscriptChunk> {
        build_schedule(SCRIPT, self.seed)
    }
}

impl SttSource for SimulatedMeeting {
    fn id(&self) -> &'static str {
        "simulated"
    }

    fn availability(&self) -> Availability {
        Availability::Ready
    }

    fn run(&mut self, sink: &mut dyn ChunkSink, control: &Control) -> Result<(), SttError> {
        let mut previous_ms = 0;
        for chunk in self.schedule() {
            if let Pace::Realtime(speed) = self.pace {
                let gap = (chunk.t_ms - previous_ms) as f32 / speed.max(0.01);
                if !control.sleep(Duration::from_secs_f32(gap / 1000.0)) {
                    return Ok(());
                }
            } else if control.is_stopped() {
                return Ok(());
            }
            previous_ms = chunk.t_ms;
            if !sink.push(chunk) {
                return Ok(());
            }
        }
        Ok(())
    }
}

/// SplitMix64: tiny, well distributed, and identical everywhere.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform integer in `lo..=hi`.
    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next() % (hi - lo + 1)
    }
}

fn build_schedule(script: &[Utterance], seed: u64) -> Vec<TranscriptChunk> {
    let mut rng = Rng(seed);
    let mut chunks = Vec::new();
    let mut t_ms = 0;
    let mut id = 0;
    for utterance in script {
        // `~` glues words that must stay in one chunk (compound nouns).
        let units: Vec<String> = utterance
            .text
            .split_whitespace()
            .map(|w| w.replace('~', " "))
            .collect();
        let mut i = 0;
        while i < units.len() {
            let take = (rng.range(1, 2) as usize).min(units.len() - i);
            let text = units[i..i + take].join(" ");
            i += take;
            id += 1;
            t_ms += rng.range(200, 600);
            chunks.push(TranscriptChunk {
                id,
                t_ms,
                speaker: utterance.speaker.to_string(),
                text,
                confidence: rng.range(80, 99) as f32 / 100.0,
            });
        }
    }
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_is_deterministic_per_seed() {
        let a = SimulatedMeeting::new(42).schedule();
        let b = SimulatedMeeting::new(42).schedule();
        let c = SimulatedMeeting::new(43).schedule();
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn gaps_stay_between_200_and_600_ms() {
        let chunks = SimulatedMeeting::default().schedule();
        let mut previous = 0;
        for chunk in &chunks {
            let gap = chunk.t_ms - previous;
            assert!((200..=600).contains(&gap), "gap {gap} at chunk {}", chunk.id);
            previous = chunk.t_ms;
        }
    }

    #[test]
    fn meeting_lasts_three_to_five_minutes() {
        let chunks = SimulatedMeeting::default().schedule();
        let total = chunks.last().unwrap().t_ms;
        assert!((180_000..=300_000).contains(&total), "duration was {total} ms");
    }

    #[test]
    fn chunks_are_well_formed() {
        let chunks = SimulatedMeeting::default().schedule();
        for (i, chunk) in chunks.iter().enumerate() {
            assert_eq!(chunk.id, i as u64 + 1);
            assert!(!chunk.text.is_empty());
            assert!(!chunk.text.contains('~'));
            assert!((0.8..=0.99).contains(&chunk.confidence));
        }
        let speakers: std::collections::BTreeSet<&str> = chunks.iter().map(|c| c.speaker.as_str()).collect();
        assert_eq!(speakers.len(), 4);
    }

    #[test]
    fn instant_run_delivers_the_whole_schedule() {
        let mut meeting = SimulatedMeeting::default().with_pace(Pace::Instant);
        let mut sink: Vec<TranscriptChunk> = Vec::new();
        meeting.run(&mut sink, &Control::new()).unwrap();
        assert_eq!(sink, meeting.schedule());
    }

    #[test]
    fn stopped_control_ends_the_run() {
        let control = Control::new();
        control.stop();
        let mut sink: Vec<TranscriptChunk> = Vec::new();
        SimulatedMeeting::default().run(&mut sink, &control).unwrap();
        assert!(sink.is_empty());
    }
}
