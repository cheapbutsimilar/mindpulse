//! MindPulse core: turns a live transcript into a mind-map event stream.
//!
//! The crate has no Tauri dependency. The desktop and mobile apps are thin
//! adapters over three pieces:
//!
//! * [`stt`] – the [`stt::SttSource`] trait and its implementations
//!   (built-in simulated meeting, optional microphone, optional recognisers),
//! * [`graph`] – the [`graph::GraphEngine`] state machine that turns
//!   [`TranscriptChunk`]s into [`graph::GraphEvent`]s,
//! * [`session`] – a two-thread pipeline that connects a source to an engine
//!   over `std::sync::mpsc` and yields [`session::Frame`]s.

pub mod chunk;
pub mod graph;
pub mod session;
pub mod stt;
pub mod text;

pub use chunk::TranscriptChunk;
pub use graph::{
    ClusterInfo, DecayedNode, Edge, EdgeKind, EngineConfig, GraphEngine, GraphEvent, GraphSnapshot, Node,
    NodeKind,
};
pub use session::{Frame, Session};
pub use stt::{Availability, ChunkSink, Control, SttError, SttSource};
