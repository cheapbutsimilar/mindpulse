//! Microphone capture through cpal, behind the `audio` feature.
//!
//! Capture is real, but text needs a [`Recognizer`]. With no recogniser, or
//! with one that is disabled, the source reports itself as disabled and the
//! app keeps running on the simulated meeting.

use super::{Availability, ChunkSink, Control, Recognizer, SttError, SttSource};

/// Captures the default input device and feeds fixed windows of audio to a
/// [`Recognizer`].
pub struct MicSource {
    recognizer: Option<Box<dyn Recognizer>>,
    speaker: String,
    window_secs: f32,
}

impl Default for MicSource {
    fn default() -> Self {
        Self::new()
    }
}

impl MicSource {
    /// A microphone source with no recogniser. It is disabled until one is
    /// attached with [`MicSource::with_recognizer`].
    pub fn new() -> Self {
        Self {
            recognizer: None,
            speaker: "화자".into(),
            window_secs: 4.0,
        }
    }

    pub fn with_recognizer(mut self, recognizer: Box<dyn Recognizer>) -> Self {
        self.recognizer = Some(recognizer);
        self
    }

    /// Label used for every chunk. There is no speaker diarisation.
    pub fn with_speaker(mut self, speaker: impl Into<String>) -> Self {
        self.speaker = speaker.into();
        self
    }

    /// Seconds of audio handed to the recogniser at a time.
    pub fn with_window_secs(mut self, secs: f32) -> Self {
        self.window_secs = secs.clamp(1.0, 30.0);
        self
    }

    #[cfg_attr(not(feature = "audio"), allow(dead_code))]
    fn recognizer_availability(&self) -> Availability {
        match &self.recognizer {
            None => Availability::Disabled("연결된 음성 인식기가 없습니다.".into()),
            Some(r) => match r.availability() {
                Availability::Ready => Availability::Ready,
                Availability::Disabled(reason) => {
                    Availability::Disabled(format!("음성 인식기 비활성: {reason}"))
                }
            },
        }
    }
}

/// Root mean square of a sample window, used as a cheap silence gate.
#[cfg_attr(not(feature = "audio"), allow(dead_code))]
pub(crate) fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

/// Average interleaved frames down to one channel.
#[cfg_attr(not(feature = "audio"), allow(dead_code))]
pub(crate) fn downmix(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks(channels)
        .map(|frame| frame.iter().sum::<f32>() / frame.len() as f32)
        .collect()
}

#[cfg(not(feature = "audio"))]
impl SttSource for MicSource {
    fn id(&self) -> &'static str {
        "mic"
    }

    fn availability(&self) -> Availability {
        Availability::Disabled("이 빌드에는 마이크 캡처(audio 기능)가 포함되지 않았습니다.".into())
    }

    fn run(&mut self, _sink: &mut dyn ChunkSink, _control: &Control) -> Result<(), SttError> {
        match self.availability() {
            Availability::Disabled(reason) => Err(SttError::Disabled(reason)),
            Availability::Ready => unreachable!("never ready without the audio feature"),
        }
    }
}

#[cfg(feature = "audio")]
mod capture {
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    use super::*;
    use crate::chunk::TranscriptChunk;

    /// Windows quieter than this are treated as silence and skipped.
    const SILENCE_RMS: f32 = 0.008;

    fn device_error(e: impl std::fmt::Display) -> SttError {
        SttError::Device(e.to_string())
    }

    /// Start capturing the default input device. Mono samples arrive on the
    /// returned channel for as long as the stream is alive.
    fn open_stream() -> Result<(cpal::Stream, mpsc::Receiver<Vec<f32>>, u32), SttError> {
        let host = cpal::default_host();
        let device = host
            .default_input_device()
            .ok_or_else(|| SttError::Device("입력 장치를 찾지 못했습니다.".into()))?;
        let supported = device.default_input_config().map_err(device_error)?;
        let format = supported.sample_format();
        let channels = supported.channels() as usize;
        let rate = supported.sample_rate().0;
        let config: cpal::StreamConfig = supported.into();

        let (tx, rx) = mpsc::channel::<Vec<f32>>();
        // Stream errors end the stream; the run loop then sees a closed channel.
        let on_error = |_e: cpal::StreamError| {};
        let stream = match format {
            cpal::SampleFormat::F32 => device.build_input_stream(
                &config,
                move |data: &[f32], _: &cpal::InputCallbackInfo| {
                    let _ = tx.send(downmix(data, channels));
                },
                on_error,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                &config,
                move |data: &[i16], _: &cpal::InputCallbackInfo| {
                    let floats: Vec<f32> = data.iter().map(|s| *s as f32 / 32_768.0).collect();
                    let _ = tx.send(downmix(&floats, channels));
                },
                on_error,
                None,
            ),
            cpal::SampleFormat::U16 => device.build_input_stream(
                &config,
                move |data: &[u16], _: &cpal::InputCallbackInfo| {
                    let floats: Vec<f32> = data.iter().map(|s| (*s as f32 - 32_768.0) / 32_768.0).collect();
                    let _ = tx.send(downmix(&floats, channels));
                },
                on_error,
                None,
            ),
            other => {
                return Err(SttError::Device(format!(
                    "지원하지 않는 샘플 형식입니다: {other:?}"
                )))
            }
        }
        .map_err(device_error)?;
        stream.play().map_err(device_error)?;
        Ok((stream, rx, rate))
    }

    impl MicSource {
        /// Record for `duration` and return the RMS level. Works without a
        /// recogniser; useful to check that capture itself is functional.
        pub fn measure_level(duration: Duration) -> Result<f32, SttError> {
            let (_stream, rx, _rate) = open_stream()?;
            let deadline = Instant::now() + duration;
            let mut samples = Vec::new();
            while let Some(left) = deadline.checked_duration_since(Instant::now()) {
                match rx.recv_timeout(left) {
                    Ok(block) => samples.extend(block),
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return Err(SttError::Device("오디오 스트림이 끊겼습니다.".into()))
                    }
                }
            }
            Ok(rms(&samples))
        }
    }

    impl SttSource for MicSource {
        fn id(&self) -> &'static str {
            "mic"
        }

        fn availability(&self) -> Availability {
            if let disabled @ Availability::Disabled(_) = self.recognizer_availability() {
                return disabled;
            }
            if cpal::default_host().default_input_device().is_none() {
                return Availability::Disabled("입력 장치를 찾지 못했습니다.".into());
            }
            Availability::Ready
        }

        fn run(&mut self, sink: &mut dyn ChunkSink, control: &Control) -> Result<(), SttError> {
            if let Availability::Disabled(reason) = self.availability() {
                return Err(SttError::Disabled(reason));
            }
            let (_stream, rx, rate) = open_stream()?;
            let window = (self.window_secs * rate as f32) as usize;
            let started = Instant::now();
            let mut buffer: Vec<f32> = Vec::with_capacity(window);
            let mut next_id = 1;

            while !control.is_stopped() {
                match rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(block) => {
                        if !control.is_paused() {
                            buffer.extend(block);
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return Err(SttError::Device("오디오 스트림이 끊겼습니다.".into()))
                    }
                }
                if buffer.len() < window {
                    continue;
                }
                let audio = std::mem::replace(&mut buffer, Vec::with_capacity(window));
                if rms(&audio) < SILENCE_RMS {
                    continue;
                }
                let recognizer = self
                    .recognizer
                    .as_mut()
                    .expect("availability() checked the recognizer");
                if let Some((text, confidence)) = recognizer.transcribe(&audio, rate)? {
                    let chunk = TranscriptChunk {
                        id: next_id,
                        t_ms: started.elapsed().as_millis() as u64,
                        speaker: self.speaker.clone(),
                        text,
                        confidence,
                    };
                    next_id += 1;
                    if !sink.push(chunk) {
                        break;
                    }
                }
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_recognizer_the_mic_is_disabled() {
        let mut mic = MicSource::new();
        let availability = mic.availability();
        assert!(!availability.is_ready());
        assert!(!availability.reason().unwrap().is_empty());
        let mut sink: Vec<crate::TranscriptChunk> = Vec::new();
        assert!(matches!(
            mic.run(&mut sink, &Control::new()),
            Err(SttError::Disabled(_))
        ));
        assert!(sink.is_empty());
    }

    #[test]
    fn disabled_recognizer_reason_is_passed_through() {
        let whisper = super::super::WhisperRsAdapter::new("/nonexistent/model.bin");
        let mic = MicSource::new().with_recognizer(Box::new(whisper));
        let reason = mic.recognizer_availability();
        assert!(reason.reason().unwrap().starts_with("음성 인식기 비활성"));
    }

    #[test]
    fn downmix_and_rms() {
        assert_eq!(downmix(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(downmix(&[0.25, 0.75], 1), vec![0.25, 0.75]);
        assert_eq!(rms(&[]), 0.0);
        assert!((rms(&[0.5, -0.5]) - 0.5).abs() < 1e-6);
    }
}
