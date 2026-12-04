//! Local speech-to-text through whisper.cpp (`whisper-rs`).
//!
//! Compiled in only with the `whisper` feature. Without the feature, or
//! without a model file on disk, the adapter reports itself as disabled and
//! `transcribe` returns [`SttError::Disabled`].

use std::path::{Path, PathBuf};

use super::{Availability, Recognizer, SttError};

/// A [`Recognizer`] that runs a ggml Whisper model on the device.
pub struct WhisperRsAdapter {
    model_path: PathBuf,
    language: String,
    #[cfg(feature = "whisper")]
    context: Option<whisper_rs::WhisperContext>,
}

impl WhisperRsAdapter {
    /// `model_path` points at a ggml model file such as `ggml-base.bin`.
    /// Nothing is loaded until the first call to `transcribe`.
    pub fn new(model_path: impl Into<PathBuf>) -> Self {
        Self {
            model_path: model_path.into(),
            language: "ko".into(),
            #[cfg(feature = "whisper")]
            context: None,
        }
    }

    pub fn with_language(mut self, language: impl Into<String>) -> Self {
        self.language = language.into();
        self
    }

    pub fn model_path(&self) -> &Path {
        &self.model_path
    }

    pub fn language(&self) -> &str {
        &self.language
    }
}

impl Recognizer for WhisperRsAdapter {
    fn id(&self) -> &'static str {
        "whisper"
    }

    fn availability(&self) -> Availability {
        if !cfg!(feature = "whisper") {
            return Availability::Disabled(
                "이 빌드에는 로컬 STT(whisper 기능)가 포함되지 않았습니다.".into(),
            );
        }
        if !self.model_path.is_file() {
            return Availability::Disabled(format!(
                "Whisper 모델 파일이 없습니다: {}",
                self.model_path.display()
            ));
        }
        Availability::Ready
    }

    #[cfg(not(feature = "whisper"))]
    fn transcribe(&mut self, _samples: &[f32], _sample_rate: u32) -> Result<Option<(String, f32)>, SttError> {
        match self.availability() {
            Availability::Disabled(reason) => Err(SttError::Disabled(reason)),
            Availability::Ready => unreachable!("never ready without the whisper feature"),
        }
    }

    #[cfg(feature = "whisper")]
    fn transcribe(&mut self, samples: &[f32], sample_rate: u32) -> Result<Option<(String, f32)>, SttError> {
        use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

        if let Availability::Disabled(reason) = self.availability() {
            return Err(SttError::Disabled(reason));
        }
        let fail = |e: whisper_rs::WhisperError| SttError::Recognizer(e.to_string());

        if self.context.is_none() {
            let path = self.model_path.to_string_lossy().into_owned();
            let context =
                WhisperContext::new_with_params(&path, WhisperContextParameters::default()).map_err(fail)?;
            self.context = Some(context);
        }
        let context = self.context.as_ref().expect("context was just loaded");

        let audio = resample_to_16k(samples, sample_rate);
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(Some(&self.language));
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_special(false);
        params.set_print_timestamps(false);

        let mut state = context.create_state().map_err(fail)?;
        state.full(params, &audio).map_err(fail)?;
        let segments = state.full_n_segments().map_err(fail)?;
        let mut text = String::new();
        for i in 0..segments {
            text.push_str(&state.full_get_segment_text(i).map_err(fail)?);
        }
        let text = text.trim().to_string();
        if text.is_empty() {
            return Ok(None);
        }
        // whisper.cpp exposes per-token probabilities, not one utterance
        // confidence. A fixed value is reported instead of a made-up one.
        Ok(Some((text, 0.5)))
    }
}

/// Linear resampling to the 16 kHz that Whisper expects.
#[cfg_attr(not(feature = "whisper"), allow(dead_code))]
pub(crate) fn resample_to_16k(samples: &[f32], sample_rate: u32) -> Vec<f32> {
    const TARGET: u32 = 16_000;
    if sample_rate == TARGET || samples.is_empty() || sample_rate == 0 {
        return samples.to_vec();
    }
    let out_len = (samples.len() as u64 * TARGET as u64 / sample_rate as u64) as usize;
    let step = sample_rate as f64 / TARGET as f64;
    (0..out_len)
        .map(|i| {
            let pos = i as f64 * step;
            let i0 = pos.floor() as usize;
            let i1 = (i0 + 1).min(samples.len() - 1);
            let frac = (pos - i0 as f64) as f32;
            samples[i0] * (1.0 - frac) + samples[i1] * frac
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_model_or_feature_is_reported_as_disabled() {
        let mut adapter = WhisperRsAdapter::new("/nonexistent/ggml-base.bin");
        let availability = adapter.availability();
        assert!(!availability.is_ready());
        let reason = availability.reason().unwrap();
        if cfg!(feature = "whisper") {
            assert!(reason.contains("/nonexistent/ggml-base.bin"));
        } else {
            assert!(reason.contains("whisper"));
        }
        assert!(matches!(
            adapter.transcribe(&[0.0; 16], 16_000),
            Err(SttError::Disabled(_))
        ));
    }

    #[test]
    fn resampling_changes_length_by_the_rate_ratio() {
        let input: Vec<f32> = (0..480).map(|i| i as f32).collect();
        let out = resample_to_16k(&input, 48_000);
        assert_eq!(out.len(), 160);
        assert_eq!(out[0], 0.0);
        assert_eq!(out[1], 3.0);
        assert_eq!(resample_to_16k(&input, 16_000), input);
    }
}
