//! Cloud speech-to-text: the interface only.
//!
//! No HTTP client is bundled and no provider has been tested. The adapter
//! encodes audio as WAV, hands it to an injected [`HttpTransport`], and reads
//! `{"text": "...", "confidence": 0.9}` from the response. Without an API key
//! and a transport it reports itself as disabled.

use super::{Availability, Recognizer, SttError};

/// Sends one audio clip to a speech-to-text endpoint.
///
/// The app that embeds the core supplies this, so the core stays free of
/// network dependencies.
pub trait HttpTransport: Send {
    /// POST `wav` to `endpoint` with `api_key` and return the response body.
    fn post_audio(&mut self, endpoint: &str, api_key: &str, wav: &[u8]) -> Result<String, String>;
}

/// A [`Recognizer`] backed by a remote HTTP service.
pub struct CloudSttAdapter {
    endpoint: String,
    api_key: Option<String>,
    transport: Option<Box<dyn HttpTransport>>,
}

impl CloudSttAdapter {
    /// An adapter with no key and no transport. It is disabled until both
    /// are set.
    pub fn new(endpoint: impl Into<String>) -> Self {
        Self {
            endpoint: endpoint.into(),
            api_key: None,
            transport: None,
        }
    }

    pub fn with_api_key(mut self, key: impl Into<String>) -> Self {
        let key = key.into();
        self.api_key = (!key.trim().is_empty()).then_some(key);
        self
    }

    pub fn with_transport(mut self, transport: Box<dyn HttpTransport>) -> Self {
        self.transport = Some(transport);
        self
    }
}

impl Recognizer for CloudSttAdapter {
    fn id(&self) -> &'static str {
        "cloud"
    }

    fn availability(&self) -> Availability {
        if self.api_key.is_none() {
            Availability::Disabled("API 키가 설정되지 않았습니다.".into())
        } else if self.transport.is_none() {
            Availability::Disabled("이 빌드에는 HTTP 전송 계층이 연결되지 않았습니다.".into())
        } else {
            Availability::Ready
        }
    }

    fn transcribe(&mut self, samples: &[f32], sample_rate: u32) -> Result<Option<(String, f32)>, SttError> {
        if let Availability::Disabled(reason) = self.availability() {
            return Err(SttError::Disabled(reason));
        }
        let (Some(key), Some(transport)) = (self.api_key.as_deref(), self.transport.as_mut()) else {
            unreachable!("availability() checked both");
        };
        let wav = encode_wav(samples, sample_rate);
        let body = transport
            .post_audio(&self.endpoint, key, &wav)
            .map_err(SttError::Recognizer)?;
        let value: serde_json::Value = serde_json::from_str(&body)
            .map_err(|e| SttError::Recognizer(format!("invalid response: {e}")))?;
        let text = value["text"].as_str().unwrap_or("").trim().to_string();
        if text.is_empty() {
            return Ok(None);
        }
        let confidence = value["confidence"].as_f64().unwrap_or(0.5) as f32;
        Ok(Some((text, confidence.clamp(0.0, 1.0))))
    }
}

/// Mono 16-bit PCM WAV.
pub(crate) fn encode_wav(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeTransport {
        response: Result<String, String>,
        seen: std::sync::mpsc::Sender<(String, String, usize)>,
    }

    impl HttpTransport for FakeTransport {
        fn post_audio(&mut self, endpoint: &str, api_key: &str, wav: &[u8]) -> Result<String, String> {
            let _ = self.seen.send((endpoint.into(), api_key.into(), wav.len()));
            self.response.clone()
        }
    }

    #[test]
    fn disabled_without_key_or_transport() {
        let mut bare = CloudSttAdapter::new("https://stt.example/v1");
        assert!(!bare.availability().is_ready());
        assert!(matches!(
            bare.transcribe(&[0.0; 8], 16_000),
            Err(SttError::Disabled(_))
        ));

        let keyed = CloudSttAdapter::new("https://stt.example/v1").with_api_key("k");
        assert!(keyed.availability().reason().unwrap().contains("HTTP"));

        let blank = CloudSttAdapter::new("https://stt.example/v1").with_api_key("  ");
        assert!(blank.availability().reason().unwrap().contains("API"));
    }

    #[test]
    fn posts_wav_and_parses_the_response() {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut adapter = CloudSttAdapter::new("https://stt.example/v1")
            .with_api_key("secret")
            .with_transport(Box::new(FakeTransport {
                response: Ok(r#"{"text":" 온보딩 퍼널 ","confidence":0.91}"#.into()),
                seen: tx,
            }));
        assert!(adapter.availability().is_ready());
        let result = adapter.transcribe(&[0.0; 160], 16_000).unwrap();
        assert_eq!(result, Some(("온보딩 퍼널".to_string(), 0.91)));
        assert_eq!(
            rx.recv().unwrap(),
            (
                "https://stt.example/v1".to_string(),
                "secret".to_string(),
                44 + 320
            )
        );
    }

    #[test]
    fn transport_failure_is_a_recognizer_error() {
        let (tx, _rx) = std::sync::mpsc::channel();
        let mut adapter = CloudSttAdapter::new("e")
            .with_api_key("k")
            .with_transport(Box::new(FakeTransport {
                response: Err("timeout".into()),
                seen: tx,
            }));
        assert_eq!(
            adapter.transcribe(&[0.0; 4], 16_000),
            Err(SttError::Recognizer("timeout".into()))
        );
    }

    #[test]
    fn wav_header_is_valid() {
        let wav = encode_wav(&[0.0, 1.0, -1.0], 16_000);
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(wav.len(), 44 + 6);
        assert_eq!(&wav[46..48], &i16::MAX.to_le_bytes());
    }
}
