//! End-to-end checks on the built-in meeting: determinism, the event
//! protocol the UI depends on, and the rules firing at least once.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use mindpulse_core::session::collect_frames;
use mindpulse_core::stt::{Pace, SimulatedMeeting};
use mindpulse_core::{
    Availability, ChunkSink, ClusterInfo, Control, Edge, EngineConfig, Frame, GraphEngine, GraphEvent,
    GraphSnapshot, Node, Session, SttError, SttSource, TranscriptChunk,
};

fn demo_frames() -> Vec<Frame> {
    let mut source = SimulatedMeeting::default().with_pace(Pace::Instant);
    collect_frames(&mut source, EngineConfig::default()).expect("simulated source never fails")
}

/// A listener that knows nothing but the event stream, like the UI.
#[derive(Default)]
struct Mirror {
    nodes: BTreeMap<u32, Node>,
    edges: BTreeMap<(u32, u32), Edge>,
    cluster_labels: BTreeMap<u32, String>,
}

impl Mirror {
    fn apply(&mut self, event: &GraphEvent) {
        match event {
            GraphEvent::NodeSpawn { node } => {
                assert!(
                    self.nodes.insert(node.id, node.clone()).is_none(),
                    "node {} spawned twice",
                    node.id
                );
            }
            GraphEvent::NodeUpdate {
                id,
                label,
                weight,
                mentions,
                kind,
                last_seen_ms,
                chunk_id,
            } => {
                let node = self.nodes.get_mut(id).expect("update for a known node");
                node.label = label.clone();
                node.weight = *weight;
                node.mentions = *mentions;
                node.kind = *kind;
                node.last_seen_ms = *last_seen_ms;
                if let Some(chunk) = chunk_id {
                    node.transcript_refs.push(*chunk);
                }
            }
            GraphEvent::EdgeLink { edge } => {
                assert!(self.nodes.contains_key(&edge.from), "edge from unknown node");
                assert!(self.nodes.contains_key(&edge.to), "edge to unknown node");
                let key = (edge.from.min(edge.to), edge.from.max(edge.to));
                self.edges.insert(key, edge.clone());
            }
            GraphEvent::ClusterForm {
                cluster,
                label,
                members,
            } => {
                assert!(!members.is_empty());
                for id in members {
                    self.nodes.get_mut(id).expect("cluster member exists").cluster = *cluster;
                }
                self.cluster_labels.insert(*cluster, label.clone());
            }
            GraphEvent::NodeSplit { parent, children } => {
                assert!(self.nodes.contains_key(parent), "split of unknown node");
                assert!(children.len() >= 2);
                for child in children {
                    assert!(self.nodes.insert(child.id, child.clone()).is_none());
                }
            }
            GraphEvent::NodeMerge { a, b } => {
                let gone = self.nodes.remove(b).expect("merged node exists");
                let node = self.nodes.get_mut(a).expect("survivor exists");
                node.first_seen_ms = node.first_seen_ms.min(gone.first_seen_ms);
                node.transcript_refs.extend(gone.transcript_refs);
                node.transcript_refs.sort_unstable();
                node.transcript_refs.dedup();
                self.edges.retain(|k, _| k.0 != *b && k.1 != *b);
            }
            GraphEvent::Decay { nodes, .. } => {
                for decayed in nodes {
                    self.nodes
                        .get_mut(&decayed.id)
                        .expect("decay for a known node")
                        .weight = decayed.weight;
                }
            }
            GraphEvent::Prune { id } => {
                assert!(self.nodes.remove(id).is_some(), "prune of unknown node");
                self.edges.retain(|k, _| k.0 != *id && k.1 != *id);
            }
        }
    }

    fn snapshot(&self) -> GraphSnapshot {
        let mut members: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
        for node in self.nodes.values() {
            members.entry(node.cluster).or_default().push(node.id);
        }
        GraphSnapshot {
            nodes: self.nodes.values().cloned().collect(),
            edges: self.edges.values().cloned().collect(),
            clusters: members
                .into_iter()
                .filter(|(_, m)| m.len() >= 2)
                .map(|(cluster, members)| ClusterInfo {
                    cluster,
                    label: self.cluster_labels[&cluster].clone(),
                    members,
                })
                .collect(),
        }
    }
}

/// A short description of where two snapshots differ.
fn first_difference(seen: &GraphSnapshot, real: &GraphSnapshot) -> String {
    for (a, b) in seen.nodes.iter().zip(&real.nodes) {
        if a != b {
            return format!("node {a:?} vs {b:?}");
        }
    }
    for (a, b) in seen.edges.iter().zip(&real.edges) {
        if a != b {
            return format!("edge {a:?} vs {b:?}");
        }
    }
    for (a, b) in seen.clusters.iter().zip(&real.clusters) {
        if a != b {
            return format!("cluster {a:?} vs {b:?}");
        }
    }
    format!(
        "sizes {}/{}/{} vs {}/{}/{}",
        seen.nodes.len(),
        seen.edges.len(),
        seen.clusters.len(),
        real.nodes.len(),
        real.edges.len(),
        real.clusters.len()
    )
}

#[test]
fn the_same_seed_gives_the_same_event_stream() {
    let a = serde_json::to_string(&demo_frames()).unwrap();
    let b = serde_json::to_string(&demo_frames()).unwrap();
    assert_eq!(a, b);
}

#[test]
fn replaying_events_reproduces_the_engine_state_after_every_chunk() {
    let chunks = SimulatedMeeting::default().schedule();
    let mut engine = GraphEngine::default();
    let mut mirror = Mirror::default();
    for chunk in &chunks {
        for event in engine.ingest(chunk) {
            mirror.apply(&event);
        }
        let (seen, real) = (mirror.snapshot(), engine.snapshot());
        if seen != real {
            panic!(
                "mirror diverged at chunk {}: {}",
                chunk.id,
                first_difference(&seen, &real)
            );
        }
    }
    assert!(engine.node_count() > 10);
}

#[test]
fn the_demo_exercises_every_event_type() {
    let mut seen = BTreeSet::new();
    for frame in demo_frames() {
        for event in frame.events {
            seen.insert(match event {
                GraphEvent::NodeSpawn { .. } => "NodeSpawn",
                GraphEvent::NodeUpdate { .. } => "NodeUpdate",
                GraphEvent::EdgeLink { .. } => "EdgeLink",
                GraphEvent::ClusterForm { .. } => "ClusterForm",
                GraphEvent::NodeSplit { .. } => "NodeSplit",
                GraphEvent::NodeMerge { .. } => "NodeMerge",
                GraphEvent::Decay { .. } => "Decay",
                GraphEvent::Prune { .. } => "Prune",
            });
        }
    }
    let expected: BTreeSet<&str> = [
        "NodeSpawn",
        "NodeUpdate",
        "EdgeLink",
        "ClusterForm",
        "NodeSplit",
        "NodeMerge",
        "Decay",
        "Prune",
    ]
    .into();
    assert_eq!(seen, expected);
}

#[test]
fn the_demo_produces_all_edge_and_node_kinds() {
    let mut edge_kinds = BTreeSet::new();
    let mut node_kinds = BTreeSet::new();
    for frame in demo_frames() {
        for event in frame.events {
            match event {
                GraphEvent::EdgeLink { edge } => {
                    edge_kinds.insert(edge.kind);
                }
                GraphEvent::NodeUpdate { kind, .. } => {
                    node_kinds.insert(kind);
                }
                _ => {}
            }
        }
    }
    assert_eq!(edge_kinds.len(), 3, "edge kinds seen: {edge_kinds:?}");
    assert_eq!(node_kinds.len(), 5, "node kinds seen: {node_kinds:?}");
}

#[test]
fn graph_invariants_hold_after_every_chunk() {
    let chunks = SimulatedMeeting::default().schedule();
    let cfg = EngineConfig::default();
    let mut engine = GraphEngine::new(cfg.clone());
    for chunk in &chunks {
        engine.ingest(chunk);
        let snapshot = engine.snapshot();
        let ids: BTreeSet<u32> = snapshot.nodes.iter().map(|n| n.id).collect();
        for node in &snapshot.nodes {
            assert!(node.weight >= cfg.prune_weight && node.weight <= cfg.max_node_weight);
            assert!(node.mentions >= 1);
            assert!(node.first_seen_ms <= node.last_seen_ms);
            assert!(node.last_seen_ms <= chunk.t_ms);
            assert!(node.transcript_refs.windows(2).all(|w| w[0] < w[1]));
            assert!(node.transcript_refs.iter().all(|r| *r <= chunk.id));
            assert!(!node.label.is_empty());
        }
        for edge in &snapshot.edges {
            assert_ne!(edge.from, edge.to);
            assert!(ids.contains(&edge.from) && ids.contains(&edge.to));
            assert!(edge.weight > 0.0 && edge.weight <= cfg.max_edge_weight);
        }
        assert!(
            snapshot.nodes.len() <= 80,
            "graph grew to {} nodes",
            snapshot.nodes.len()
        );
    }
}

#[test]
fn chunk_json_has_exactly_the_documented_fields() {
    let frames = demo_frames();
    let value = serde_json::to_value(&frames[0]).unwrap();
    let keys: Vec<&str> = value["chunk"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, ["confidence", "id", "speaker", "t_ms", "text"]);
    let first_event = frames
        .iter()
        .flat_map(|f| f.events.iter())
        .next()
        .expect("the first chunks spawn a node");
    assert_eq!(serde_json::to_value(first_event).unwrap()["type"], "NodeSpawn");
}

#[test]
fn threaded_session_matches_the_synchronous_run() {
    let source = SimulatedMeeting::default().with_pace(Pace::Instant);
    let (session, frames) = Session::spawn(Box::new(source), EngineConfig::default());
    let received: Vec<Frame> = frames.iter().collect();
    assert_eq!(received, demo_frames());
    assert!(!session.snapshot().nodes.is_empty());
    session.stop().unwrap();
}

#[test]
fn pause_holds_the_stream_and_resume_continues_it() {
    // 400x real time: about 1 ms between chunks.
    let source = SimulatedMeeting::default().with_pace(Pace::Realtime(400.0));
    let (session, frames) = Session::spawn(Box::new(source), EngineConfig::default());
    frames.recv_timeout(Duration::from_secs(5)).expect("first frame");

    session.pause();
    assert!(session.is_paused());
    std::thread::sleep(Duration::from_millis(100));
    while frames.try_recv().is_ok() {}
    std::thread::sleep(Duration::from_millis(200));
    assert!(frames.try_recv().is_err(), "frames arrived while paused");

    session.resume();
    frames
        .recv_timeout(Duration::from_secs(5))
        .expect("frame after resume");
    session.stop().unwrap();
    assert!(frames.iter().count() < 1000);
}

/// Says one sentence, then stays silent until stopped, like a microphone in
/// a quiet room.
struct OneSentenceThenSilence;

impl SttSource for OneSentenceThenSilence {
    fn id(&self) -> &'static str {
        "one-sentence"
    }

    fn availability(&self) -> Availability {
        Availability::Ready
    }

    fn run(&mut self, sink: &mut dyn ChunkSink, control: &Control) -> Result<(), SttError> {
        sink.push(TranscriptChunk {
            id: 1,
            t_ms: 1_000,
            speaker: "지현".into(),
            text: "온보딩 화면".into(),
            confidence: 0.9,
        });
        while control.sleep(Duration::from_millis(10)) {}
        Ok(())
    }
}

fn fast_decay(decay_after_ms: u64) -> EngineConfig {
    EngineConfig {
        decay_interval_ms: 20,
        decay_after_ms,
        ..EngineConfig::default()
    }
}

#[test]
fn silence_decays_and_prunes_nodes_without_new_chunks() {
    let (session, frames) = Session::spawn_with_tick(
        Box::new(OneSentenceThenSilence),
        fast_decay(60),
        Duration::from_millis(10),
    );
    let first = frames
        .recv_timeout(Duration::from_secs(5))
        .expect("the chunk frame");
    assert!(first.chunk.is_some());
    let spawned = first
        .events
        .iter()
        .filter(|e| matches!(e, GraphEvent::NodeSpawn { .. }))
        .count();
    assert!(spawned > 0);

    // No more chunks will come. Decay and prune must arrive anyway.
    let (mut decays, mut prunes) = (0, 0);
    while prunes < spawned {
        let frame = frames
            .recv_timeout(Duration::from_secs(5))
            .expect("silence must keep producing decay frames until every node is pruned");
        assert!(frame.chunk.is_none(), "the source said nothing more");
        assert!(!frame.events.is_empty(), "empty ticks are not sent");
        for event in &frame.events {
            match event {
                GraphEvent::Decay { t_ms, .. } => {
                    assert!(*t_ms > 1_000);
                    decays += 1;
                }
                GraphEvent::Prune { .. } => prunes += 1,
                _ => {}
            }
        }
    }
    assert!(decays > 0);
    assert!(session.snapshot().nodes.is_empty());
    session.stop().unwrap();
}

#[test]
fn the_silence_clock_stops_while_paused() {
    let (session, frames) = Session::spawn_with_tick(
        Box::new(OneSentenceThenSilence),
        fast_decay(400),
        Duration::from_millis(10),
    );
    frames
        .recv_timeout(Duration::from_secs(5))
        .expect("the chunk frame");
    session.pause();
    let before = session.snapshot();
    assert!(!before.nodes.is_empty());

    // Well past decay_after_ms of wall time, but none of it counts.
    std::thread::sleep(Duration::from_millis(900));
    assert!(frames.try_recv().is_err(), "the graph decayed while paused");
    assert_eq!(session.snapshot(), before);

    session.resume();
    let frame = frames
        .recv_timeout(Duration::from_secs(5))
        .expect("decay after resume");
    assert!(frame.chunk.is_none());
    session.stop().unwrap();
}

#[test]
fn committed_web_fixture_matches_the_engine() {
    // The browser preview replays this file. Regenerate it with:
    // cargo run -p mindpulse-core --example export_session -- src/fixtures/demo-session.json
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../src/fixtures/demo-session.json"
    );
    let text = std::fs::read_to_string(path).expect("src/fixtures/demo-session.json exists");
    let committed: serde_json::Value = serde_json::from_str(&text).unwrap();
    // Go through text so that f32 values round-trip the same way on both sides.
    let current: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&demo_frames()).unwrap()).unwrap();
    assert!(
        committed == current,
        "src/fixtures/demo-session.json is stale; regenerate it with the export_session example"
    );
}
