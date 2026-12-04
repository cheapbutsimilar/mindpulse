//! Real-time graph state machine.
//!
//! [`GraphEngine::ingest`] takes one [`TranscriptChunk`] and returns the
//! [`GraphEvent`]s it caused. The engine is deterministic: the same chunks in
//! the same order always produce the same events.
//!
//! # Rules
//!
//! All thresholds live in [`EngineConfig`].
//!
//! * **Match or spawn.** Each keyword phrase from [`crate::text`] is compared
//!   with every node label. Similarity ≥ `match_threshold` reinforces the best
//!   node. Otherwise, a two-word phrase whose one word exactly names an
//!   existing single-word node reinforces that node (the *anchor*) and records
//!   the phrase as a *facet*. Otherwise a new node spawns.
//! * **Link.** A touched node is linked to the nodes touched just before it
//!   (`link_window_ms`, at most `link_fanout`). Within one speaker turn the
//!   edge is `Relates`. Across turns it takes the turn's stance: `Contradicts`
//!   after a cue such as "하지만", `Supports` after a cue such as "동의".
//!   Labels with similarity ≥ `relate_threshold` are also linked.
//! * **Cluster.** A node starts in its own cluster. Whenever one of its edges
//!   is at or above `cluster_join_weight`, the node moves to the cluster that
//!   pulls it hardest: summed strong-edge weight into the cluster divided by
//!   the square root of the cluster's size.
//! * **Split.** An anchor with ≥ `split_mentions` mentions and ≥ 2 facets
//!   splits: each facet becomes a child node linked to the parent.
//! * **Merge.** Two nodes in the same cluster whose labels share at least
//!   `merge_threshold` of their character bigrams merge (`리텐션` and
//!   `리텐션율`), unless one label only adds a word to the other (`가격` and
//!   `가격 정책` are a topic and its sub-topic, not duplicates). The one with more mentions survives and takes
//!   the shorter of the two labels. A split parent and its children never
//!   merge back.
//! * **Decay and prune.** Every `decay_interval_ms`, nodes idle for
//!   `decay_after_ms` lose weight (`× decay_factor`). Below `prune_weight` a
//!   node is pruned, except decisions and actions, which stay at the floor.
//! * **Kind.** A cue word (decision, action, risk) or a trailing `?`
//!   (question) sets the kind of the last `kind_scope` nodes touched in that
//!   sentence. Korean puts the verb last, so those are what the cue is about.
//! * **Speakers.** Names of people who have spoken are never keywords.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::chunk::TranscriptChunk;
use crate::text;

/// What a node represents. Later variants take priority when cues conflict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum NodeKind {
    Topic,
    Question,
    Risk,
    Action,
    Decision,
}

/// How two nodes relate. Later variants take priority when edges combine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum EdgeKind {
    Relates,
    Supports,
    Contradicts,
}

/// A concept in the mind map.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Node {
    pub id: u32,
    pub label: String,
    pub kind: NodeKind,
    /// Importance, raised by mentions and lowered by decay.
    pub weight: f32,
    /// Cluster id. Equal to the id of the node that founded the cluster.
    pub cluster: u32,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    pub mentions: u32,
    /// Ids of the transcript chunks that mentioned this node, ascending.
    pub transcript_refs: Vec<u64>,
}

/// An undirected link. `from` is the endpoint that was touched when the edge
/// was first created.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Edge {
    pub from: u32,
    pub to: u32,
    pub kind: EdgeKind,
    pub weight: f32,
}

/// A node weight after decay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecayedNode {
    pub id: u32,
    pub weight: f32,
}

/// Everything the engine can tell a listener.
///
/// Applying the events in order to an empty graph reproduces
/// [`GraphEngine::snapshot`]; `tests/event_stream.rs` checks this.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum GraphEvent {
    /// A new node appeared.
    NodeSpawn { node: Node },
    /// An existing node was mentioned again or changed kind.
    /// `chunk_id` is set when a mention caused the update.
    NodeUpdate {
        id: u32,
        label: String,
        weight: f32,
        mentions: u32,
        kind: NodeKind,
        last_seen_ms: u64,
        chunk_id: Option<u64>,
    },
    /// An edge was created or changed. Listeners upsert by endpoint pair.
    EdgeLink { edge: Edge },
    /// A cluster changed its members or its label (the label of its heaviest
    /// node). Listeners set the cluster of every listed member. A cluster with
    /// a single member is announced only when that node moved into it.
    ClusterForm {
        cluster: u32,
        label: String,
        members: Vec<u32>,
    },
    /// `parent` split off `children`. Edges to the children follow.
    NodeSplit { parent: u32, children: Vec<Node> },
    /// `b` was absorbed into `a`. Listeners remove `b` with its edges and add
    /// its transcript refs to `a`; updated edges and weights follow.
    NodeMerge { a: u32, b: u32 },
    /// Idle nodes lost weight.
    Decay { t_ms: u64, nodes: Vec<DecayedNode> },
    /// A node faded out. Listeners remove it with its edges.
    Prune { id: u32 },
}

/// A cluster with two or more members.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClusterInfo {
    pub cluster: u32,
    pub label: String,
    pub members: Vec<u32>,
}

/// The full graph at one moment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GraphSnapshot {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub clusters: Vec<ClusterInfo>,
}

/// Thresholds for the rules described in the module documentation.
#[derive(Debug, Clone, PartialEq)]
pub struct EngineConfig {
    pub match_threshold: f32,
    pub relate_threshold: f32,
    /// Minimum character-bigram Jaccard for a merge.
    pub merge_threshold: f32,
    pub link_window_ms: u64,
    pub link_fanout: usize,
    pub cluster_join_weight: f32,
    pub split_mentions: u32,
    pub split_max_children: usize,
    /// How many of the most recent nodes in a sentence a kind cue applies to.
    pub kind_scope: usize,
    pub decay_interval_ms: u64,
    pub decay_after_ms: u64,
    pub decay_factor: f32,
    pub prune_weight: f32,
    pub max_node_weight: f32,
    pub max_edge_weight: f32,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            match_threshold: 0.6,
            relate_threshold: 0.25,
            merge_threshold: 0.5,
            link_window_ms: 4_000,
            link_fanout: 2,
            cluster_join_weight: 2.0,
            split_mentions: 5,
            split_max_children: 3,
            kind_scope: 2,
            decay_interval_ms: 5_000,
            decay_after_ms: 40_000,
            decay_factor: 0.82,
            prune_weight: 0.35,
            max_node_weight: 8.0,
            max_edge_weight: 8.0,
        }
    }
}

const CONTRADICT_CUES: &[&str] = &["하지만", "반대로", "근데", "그런데", "반면", "오히려"];
const SUPPORT_CUES: &[&str] = &["동의", "맞아요", "맞습니다", "좋습니다", "좋네요", "찬성"];
const DECISION_CUES: &[&str] = &["결정", "확정", "하기로", "옮기기로", "합의"];
const ACTION_CUES: &[&str] = &[
    "담당",
    "부탁",
    "맡아",
    "봐주세요",
    "공유하겠",
    "보내겠",
    "추가하겠",
];
const RISK_CUES: &[&str] = &["리스크", "우려", "위험", "걱정", "부담", "타격"];

fn has_cue(text: &str, cues: &[&str]) -> bool {
    cues.iter().any(|c| text.contains(c))
}

fn kind_cue(text: &str) -> NodeKind {
    if has_cue(text, DECISION_CUES) {
        NodeKind::Decision
    } else if has_cue(text, ACTION_CUES) {
        NodeKind::Action
    } else if has_cue(text, RISK_CUES) {
        NodeKind::Risk
    } else {
        NodeKind::Topic
    }
}

fn pair(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}

#[derive(Debug, Clone)]
struct Facet {
    phrase: String,
    count: u32,
    refs: Vec<u64>,
}

#[derive(Debug, Clone)]
struct NodeState {
    node: Node,
    /// Phrases seen around this node, keyed by the other word in the phrase.
    facets: BTreeMap<String, Facet>,
}

#[derive(Debug, Clone, Copy)]
struct Recent {
    node: u32,
    t_ms: u64,
    turn: u32,
}

/// The state machine. See the module documentation for the rules.
#[derive(Debug, Clone)]
pub struct GraphEngine {
    cfg: EngineConfig,
    nodes: BTreeMap<u32, NodeState>,
    edges: BTreeMap<(u32, u32), Edge>,
    next_id: u32,
    recent: VecDeque<Recent>,
    turn: u32,
    speaker: Option<String>,
    speakers: BTreeSet<String>,
    stance: Option<EdgeKind>,
    sentence_nodes: Vec<u32>,
    next_decay_ms: u64,
    no_merge: BTreeSet<(u32, u32)>,
    moved: Vec<u32>,
    emitted_clusters: BTreeMap<u32, (String, Vec<u32>)>,
    /// The cluster each node was last announced in.
    announced: BTreeMap<u32, u32>,
}

impl Default for GraphEngine {
    fn default() -> Self {
        Self::new(EngineConfig::default())
    }
}

impl GraphEngine {
    pub fn new(cfg: EngineConfig) -> Self {
        let next_decay_ms = cfg.decay_interval_ms;
        Self {
            cfg,
            nodes: BTreeMap::new(),
            edges: BTreeMap::new(),
            next_id: 1,
            recent: VecDeque::new(),
            turn: 0,
            speaker: None,
            speakers: BTreeSet::new(),
            stance: None,
            sentence_nodes: Vec::new(),
            next_decay_ms,
            no_merge: BTreeSet::new(),
            moved: Vec::new(),
            emitted_clusters: BTreeMap::new(),
            announced: BTreeMap::new(),
        }
    }

    pub fn config(&self) -> &EngineConfig {
        &self.cfg
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    pub fn edge_count(&self) -> usize {
        self.edges.len()
    }

    /// Feed one chunk and return the events it caused, in order.
    pub fn ingest(&mut self, chunk: &TranscriptChunk) -> Vec<GraphEvent> {
        let mut events = Vec::new();
        self.run_decay(chunk.t_ms, &mut events);

        if self.speaker.as_deref() != Some(chunk.speaker.as_str()) {
            self.speaker = Some(chunk.speaker.clone());
            self.turn += 1;
            self.stance = None;
            self.sentence_nodes.clear();
        }
        if has_cue(&chunk.text, CONTRADICT_CUES) {
            self.stance = Some(EdgeKind::Contradicts);
        } else if has_cue(&chunk.text, SUPPORT_CUES) {
            self.stance = Some(EdgeKind::Supports);
        }

        self.speakers.insert(chunk.speaker.clone());

        let mut touched: Vec<u32> = Vec::new();
        for keyword in text::extract_keywords(&chunk.text) {
            // People in the room are not topics.
            if keyword.split(' ').any(|w| self.speakers.contains(w)) {
                continue;
            }
            let id = self.touch(&keyword, chunk, &mut events);
            if !touched.contains(&id) {
                touched.push(id);
            }
        }

        self.link_touched(&touched, chunk.t_ms, &mut events);
        self.apply_kinds(&touched, chunk, &mut events);
        self.resolve_merges(&mut events);
        self.emit_cluster_changes(&mut events);
        events
    }

    /// Advance the meeting clock without a chunk, so that decay keeps running
    /// during silence.
    pub fn tick(&mut self, t_ms: u64) -> Vec<GraphEvent> {
        let mut events = Vec::new();
        self.run_decay(t_ms, &mut events);
        self.emit_cluster_changes(&mut events);
        events
    }

    /// The current graph. Nodes are ordered by id, edges by endpoint pair.
    pub fn snapshot(&self) -> GraphSnapshot {
        let clusters = self
            .cluster_members()
            .into_iter()
            .filter(|(_, members)| members.len() >= 2)
            .map(|(cluster, members)| ClusterInfo {
                cluster,
                label: self.cluster_label(&members),
                members,
            })
            .collect();
        GraphSnapshot {
            nodes: self.nodes.values().map(|s| s.node.clone()).collect(),
            edges: self.edges.values().cloned().collect(),
            clusters,
        }
    }

    // ----- match or spawn -------------------------------------------------

    fn touch(&mut self, keyword: &str, chunk: &TranscriptChunk, events: &mut Vec<GraphEvent>) -> u32 {
        // Best full-label match. Ties go to the lower id.
        let mut best: Option<(u32, f32)> = None;
        for (id, state) in &self.nodes {
            let s = text::similarity(keyword, &state.node.label);
            if s >= self.cfg.match_threshold && best.is_none_or(|(_, b)| s > b) {
                best = Some((*id, s));
            }
        }
        if let Some((id, _)) = best {
            self.reinforce(id, chunk, events);
            self.link_lexical_neighbours(id, events);
            return id;
        }

        if let Some((anchor, other)) = self.find_anchor(keyword) {
            let state = self.nodes.get_mut(&anchor).expect("anchor exists");
            let facet = state.facets.entry(other).or_insert_with(|| Facet {
                phrase: keyword.to_string(),
                count: 0,
                refs: Vec::new(),
            });
            facet.count += 1;
            facet.refs.push(chunk.id);
            self.reinforce(anchor, chunk, events);
            self.link_lexical_neighbours(anchor, events);
            self.maybe_split(anchor, chunk.t_ms, events);
            return anchor;
        }

        let id = self.spawn(keyword, chunk, events);
        self.link_lexical_neighbours(id, events);
        id
    }

    /// For a two-word phrase, find a single-word node that is exactly one of
    /// the two words. Returns the node id and the other word.
    fn find_anchor(&self, keyword: &str) -> Option<(u32, String)> {
        let words: Vec<&str> = keyword.split(' ').collect();
        if words.len() != 2 {
            return None;
        }
        for (mine, other) in [(words[0], words[1]), (words[1], words[0])] {
            let wanted = text::normalize(mine);
            let hit = self
                .nodes
                .values()
                .find(|s| text::normalize(&s.node.label) == wanted);
            if let Some(state) = hit {
                return Some((state.node.id, other.to_string()));
            }
        }
        None
    }

    fn spawn(&mut self, label: &str, chunk: &TranscriptChunk, events: &mut Vec<GraphEvent>) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        let node = Node {
            id,
            label: label.to_string(),
            kind: NodeKind::Topic,
            weight: 1.0,
            cluster: id,
            first_seen_ms: chunk.t_ms,
            last_seen_ms: chunk.t_ms,
            mentions: 1,
            transcript_refs: vec![chunk.id],
        };
        self.announced.insert(id, id);
        events.push(GraphEvent::NodeSpawn { node: node.clone() });
        self.nodes.insert(
            id,
            NodeState {
                node,
                facets: BTreeMap::new(),
            },
        );
        id
    }

    fn reinforce(&mut self, id: u32, chunk: &TranscriptChunk, events: &mut Vec<GraphEvent>) {
        let max = self.cfg.max_node_weight;
        let state = self.nodes.get_mut(&id).expect("node exists");
        let node = &mut state.node;
        if node.transcript_refs.last() == Some(&chunk.id) {
            // Already counted for this chunk.
            return;
        }
        node.weight = (node.weight + 0.6 * chunk.confidence.clamp(0.0, 1.0)).min(max);
        node.mentions += 1;
        node.last_seen_ms = chunk.t_ms;
        node.transcript_refs.push(chunk.id);
        events.push(Self::update_event(node, Some(chunk.id)));
    }

    fn update_event(node: &Node, chunk_id: Option<u64>) -> GraphEvent {
        GraphEvent::NodeUpdate {
            id: node.id,
            label: node.label.clone(),
            weight: node.weight,
            mentions: node.mentions,
            kind: node.kind,
            last_seen_ms: node.last_seen_ms,
            chunk_id,
        }
    }

    // ----- edges ----------------------------------------------------------

    fn link_lexical_neighbours(&mut self, id: u32, events: &mut Vec<GraphEvent>) {
        let label = self.nodes[&id].node.label.clone();
        let neighbours: Vec<u32> = self
            .nodes
            .values()
            .filter(|s| s.node.id != id)
            .filter(|s| {
                let sim = text::similarity(&label, &s.node.label);
                sim >= self.cfg.relate_threshold && sim < self.cfg.match_threshold
            })
            .map(|s| s.node.id)
            .collect();
        for other in neighbours {
            self.upsert_edge(id, other, EdgeKind::Relates, 1.0, events);
        }
    }

    fn link_touched(&mut self, touched: &[u32], t_ms: u64, events: &mut Vec<GraphEvent>) {
        while let Some(front) = self.recent.front() {
            if t_ms.saturating_sub(front.t_ms) > self.cfg.link_window_ms {
                self.recent.pop_front();
            } else {
                break;
            }
        }

        for &id in touched {
            let mut targets: Vec<Recent> = Vec::new();
            for r in self.recent.iter().rev() {
                if r.node != id && !touched.contains(&r.node) && targets.iter().all(|t| t.node != r.node) {
                    targets.push(*r);
                    if targets.len() == self.cfg.link_fanout {
                        break;
                    }
                }
            }
            for target in targets {
                let kind = if target.turn == self.turn {
                    EdgeKind::Relates
                } else {
                    self.stance.unwrap_or(EdgeKind::Relates)
                };
                self.upsert_edge(id, target.node, kind, 1.0, events);
            }
        }
        // Keywords in the same chunk relate to each other.
        for (i, &a) in touched.iter().enumerate() {
            for &b in &touched[i + 1..] {
                self.upsert_edge(b, a, EdgeKind::Relates, 1.0, events);
            }
        }
        for &id in touched {
            self.recent.push_back(Recent {
                node: id,
                t_ms,
                turn: self.turn,
            });
        }
    }

    fn upsert_edge(&mut self, from: u32, to: u32, kind: EdgeKind, add: f32, events: &mut Vec<GraphEvent>) {
        if from == to || !self.nodes.contains_key(&from) || !self.nodes.contains_key(&to) {
            return;
        }
        let max = self.cfg.max_edge_weight;
        let join = self.cfg.cluster_join_weight;
        let key = pair(from, to);
        let edge = self.edges.entry(key).or_insert(Edge {
            from,
            to,
            kind,
            weight: 0.0,
        });
        let before = (edge.weight, edge.kind);
        edge.weight = (edge.weight + add).min(max);
        edge.kind = edge.kind.max(kind);
        let after = edge.weight;
        if before != (edge.weight, edge.kind) {
            events.push(GraphEvent::EdgeLink { edge: edge.clone() });
        }
        if after >= join {
            self.rebalance(from);
            self.rebalance(to);
        }
    }

    // ----- clusters -------------------------------------------------------

    fn cluster_members(&self) -> BTreeMap<u32, Vec<u32>> {
        let mut map: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
        for state in self.nodes.values() {
            map.entry(state.node.cluster).or_default().push(state.node.id);
        }
        map
    }

    fn cluster_label(&self, members: &[u32]) -> String {
        let mut best: Option<&Node> = None;
        for id in members {
            let node = &self.nodes[id].node;
            if best.is_none_or(|b| node.weight > b.weight) {
                best = Some(node);
            }
        }
        best.map(|n| n.label.clone()).unwrap_or_default()
    }

    /// Move `id` to the cluster it is most strongly tied to.
    ///
    /// The pull of a cluster is the summed weight of the node's strong edges
    /// (≥ `cluster_join_weight`) into it, divided by the square root of the
    /// cluster's size so that one large cluster does not swallow everything.
    fn rebalance(&mut self, id: u32) {
        let Some(state) = self.nodes.get(&id) else {
            return;
        };
        let current = state.node.cluster;
        let mut pull: BTreeMap<u32, f32> = BTreeMap::new();
        for (key, edge) in &self.edges {
            if edge.weight < self.cfg.cluster_join_weight {
                continue;
            }
            let other = match *key {
                (a, b) if a == id => b,
                (a, b) if b == id => a,
                _ => continue,
            };
            *pull.entry(self.nodes[&other].node.cluster).or_default() += edge.weight;
        }
        let mut sizes: BTreeMap<u32, usize> = BTreeMap::new();
        for s in self.nodes.values().filter(|s| s.node.id != id) {
            *sizes.entry(s.node.cluster).or_default() += 1;
        }
        let score = |cluster: u32| -> f32 {
            let size = sizes.get(&cluster).copied().unwrap_or(0).max(1) as f32;
            pull.get(&cluster).copied().unwrap_or(0.0) / size.sqrt()
        };
        let mut best = (current, score(current));
        for &cluster in pull.keys() {
            let s = score(cluster);
            if s > best.1 {
                best = (cluster, s);
            }
        }
        if best.0 != current {
            self.nodes.get_mut(&id).expect("node exists").node.cluster = best.0;
            self.moved.push(id);
        }
    }

    fn emit_cluster_changes(&mut self, events: &mut Vec<GraphEvent>) {
        let current: BTreeMap<u32, (String, Vec<u32>)> = self
            .cluster_members()
            .into_iter()
            .map(|(cluster, members)| (cluster, (self.cluster_label(&members), members)))
            .collect();
        for (cluster, state) in &current {
            let (label, members) = state;
            // Listeners learn a node's cluster from its spawn event and from
            // the last `ClusterForm` that listed it.
            let moved = members.iter().any(|m| self.announced.get(m) != Some(cluster));
            let changed = members.len() >= 2 && self.emitted_clusters.get(cluster) != Some(state);
            if moved || changed {
                events.push(GraphEvent::ClusterForm {
                    cluster: *cluster,
                    label: label.clone(),
                    members: members.clone(),
                });
            }
        }
        self.announced = self.nodes.values().map(|s| (s.node.id, s.node.cluster)).collect();
        self.emitted_clusters = current;
    }

    // ----- split ----------------------------------------------------------

    fn maybe_split(&mut self, parent: u32, t_ms: u64, events: &mut Vec<GraphEvent>) {
        let state = &self.nodes[&parent];
        if state.node.mentions < self.cfg.split_mentions || state.facets.len() < 2 {
            return;
        }
        let mut facets: Vec<Facet> = state.facets.values().cloned().collect();
        // Most frequent first; the BTreeMap order breaks ties by word.
        facets.sort_by_key(|f| std::cmp::Reverse(f.count));
        facets.truncate(self.cfg.split_max_children);
        let cluster = state.node.cluster;

        let mut children = Vec::new();
        for facet in facets {
            let id = self.next_id;
            self.next_id += 1;
            let node = Node {
                id,
                label: facet.phrase,
                kind: NodeKind::Topic,
                weight: (1.0 + 0.3 * facet.count as f32).min(self.cfg.max_node_weight),
                cluster,
                first_seen_ms: t_ms,
                last_seen_ms: t_ms,
                mentions: facet.count,
                transcript_refs: facet.refs,
            };
            self.announced.insert(id, cluster);
            children.push(node.clone());
            self.nodes.insert(
                id,
                NodeState {
                    node,
                    facets: BTreeMap::new(),
                },
            );
        }

        let parent_state = self.nodes.get_mut(&parent).expect("parent exists");
        parent_state.facets.clear();
        parent_state.node.weight = (parent_state.node.weight * 0.7).max(1.0);
        let parent_update = Self::update_event(&parent_state.node, None);

        let ids: Vec<u32> = children.iter().map(|c| c.id).collect();
        events.push(GraphEvent::NodeSplit { parent, children });
        events.push(parent_update);
        for (i, &child) in ids.iter().enumerate() {
            self.no_merge.insert(pair(parent, child));
            for &sibling in &ids[i + 1..] {
                self.no_merge.insert(pair(child, sibling));
            }
            // The child elaborates the parent. Weight starts at the join
            // threshold; both are already in the same cluster.
            let weight = self.cfg.cluster_join_weight;
            self.upsert_edge(child, parent, EdgeKind::Supports, weight, events);
        }
    }

    // ----- merge ----------------------------------------------------------

    fn resolve_merges(&mut self, events: &mut Vec<GraphEvent>) {
        while let Some(mover) = self.moved.pop() {
            let Some(state) = self.nodes.get(&mover) else {
                continue;
            };
            let cluster = state.node.cluster;
            let label = state.node.label.clone();
            let candidate = self
                .nodes
                .values()
                .filter(|s| s.node.id != mover && s.node.cluster == cluster)
                .filter(|s| !self.no_merge.contains(&pair(mover, s.node.id)))
                .filter(|s| !text::is_word_subset(&label, &s.node.label))
                .find(|s| text::bigram_similarity(&label, &s.node.label) >= self.cfg.merge_threshold)
                .map(|s| s.node.id);
            if let Some(other) = candidate {
                let survivor = self.merge(mover, other, events);
                // The survivor may now sit next to another near-duplicate.
                self.moved.push(survivor);
            }
        }
    }

    /// Merge two nodes and return the survivor's id.
    fn merge(&mut self, x: u32, y: u32, events: &mut Vec<GraphEvent>) -> u32 {
        let (mx, my) = (self.nodes[&x].node.mentions, self.nodes[&y].node.mentions);
        let (a, b) = if mx > my || (mx == my && x < y) {
            (x, y)
        } else {
            (y, x)
        };
        let gone = self.nodes.remove(&b).expect("merged node exists");
        events.push(GraphEvent::NodeMerge { a, b });

        let max = self.cfg.max_node_weight;
        let state = self.nodes.get_mut(&a).expect("survivor exists");
        let node = &mut state.node;
        node.weight = (node.weight + 0.5 * gone.node.weight).min(max);
        node.mentions += gone.node.mentions;
        node.kind = node.kind.max(gone.node.kind);
        // The merged concept keeps the shorter, more general name.
        if gone.node.label.chars().count() < node.label.chars().count() {
            node.label = gone.node.label.clone();
        }
        node.first_seen_ms = node.first_seen_ms.min(gone.node.first_seen_ms);
        node.last_seen_ms = node.last_seen_ms.max(gone.node.last_seen_ms);
        node.transcript_refs.extend(gone.node.transcript_refs);
        node.transcript_refs.sort_unstable();
        node.transcript_refs.dedup();
        for (word, facet) in gone.facets {
            state.facets.entry(word).or_insert(facet);
        }
        events.push(Self::update_event(&state.node, None));

        // Redirect the absorbed node's edges to the survivor.
        let moved: Vec<Edge> = self
            .edges
            .iter()
            .filter(|(k, _)| k.0 == b || k.1 == b)
            .map(|(_, e)| e.clone())
            .collect();
        self.edges.retain(|k, _| k.0 != b && k.1 != b);
        for edge in moved {
            let other = if edge.from == b { edge.to } else { edge.from };
            self.upsert_edge(a, other, edge.kind, edge.weight, events);
        }

        let renamed: Vec<(u32, u32)> = self
            .no_merge
            .iter()
            .filter(|p| p.0 == b || p.1 == b)
            .map(|p| pair(a, if p.0 == b { p.1 } else { p.0 }))
            .filter(|p| p.0 != p.1)
            .collect();
        self.no_merge.retain(|p| p.0 != b && p.1 != b);
        self.no_merge.extend(renamed);

        for r in self.recent.iter_mut() {
            if r.node == b {
                r.node = a;
            }
        }
        for id in self.sentence_nodes.iter_mut().chain(self.moved.iter_mut()) {
            if *id == b {
                *id = a;
            }
        }
        a
    }

    // ----- kinds ----------------------------------------------------------

    fn apply_kinds(&mut self, touched: &[u32], chunk: &TranscriptChunk, events: &mut Vec<GraphEvent>) {
        for &id in touched {
            self.sentence_nodes.retain(|n| *n != id);
            self.sentence_nodes.push(id);
        }
        let trimmed = chunk.text.trim_end();
        let mut cue = kind_cue(&chunk.text);
        if trimmed.ends_with('?') {
            cue = cue.max(NodeKind::Question);
        }

        if cue > NodeKind::Topic {
            // Korean puts the verb last, so the cue describes what was said
            // just before it: the last `kind_scope` nodes of the sentence.
            let scope = self.cfg.kind_scope.min(self.sentence_nodes.len());
            let targets = self.sentence_nodes[self.sentence_nodes.len() - scope..].to_vec();
            for id in targets {
                if let Some(state) = self.nodes.get_mut(&id) {
                    if state.node.kind < cue {
                        state.node.kind = cue;
                        events.push(Self::update_event(&state.node, None));
                    }
                }
            }
        }
        if trimmed.ends_with(['.', '?', '!']) {
            self.sentence_nodes.clear();
        }
    }

    // ----- decay and prune ------------------------------------------------

    fn run_decay(&mut self, t_ms: u64, events: &mut Vec<GraphEvent>) {
        while self.next_decay_ms <= t_ms {
            let now = self.next_decay_ms;
            self.next_decay_ms += self.cfg.decay_interval_ms;

            let mut decayed = Vec::new();
            let mut pruned = Vec::new();
            for state in self.nodes.values_mut() {
                let node = &mut state.node;
                if now.saturating_sub(node.last_seen_ms) < self.cfg.decay_after_ms {
                    continue;
                }
                let keep = matches!(node.kind, NodeKind::Decision | NodeKind::Action);
                let next = node.weight * self.cfg.decay_factor;
                if next < self.cfg.prune_weight {
                    if keep {
                        if node.weight > self.cfg.prune_weight {
                            node.weight = self.cfg.prune_weight;
                            decayed.push(DecayedNode {
                                id: node.id,
                                weight: node.weight,
                            });
                        }
                    } else {
                        pruned.push(node.id);
                    }
                } else {
                    node.weight = next;
                    decayed.push(DecayedNode {
                        id: node.id,
                        weight: next,
                    });
                }
            }
            if !decayed.is_empty() {
                events.push(GraphEvent::Decay {
                    t_ms: now,
                    nodes: decayed,
                });
            }
            for id in pruned {
                self.nodes.remove(&id);
                self.edges.retain(|k, _| k.0 != id && k.1 != id);
                self.recent.retain(|r| r.node != id);
                self.sentence_nodes.retain(|n| *n != id);
                self.no_merge.retain(|p| p.0 != id && p.1 != id);
                events.push(GraphEvent::Prune { id });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(id: u64, t_ms: u64, speaker: &str, text: &str) -> TranscriptChunk {
        TranscriptChunk {
            id,
            t_ms,
            speaker: speaker.into(),
            text: text.into(),
            confidence: 1.0,
        }
    }

    fn spawned(events: &[GraphEvent]) -> Vec<String> {
        events
            .iter()
            .filter_map(|e| match e {
                GraphEvent::NodeSpawn { node } => Some(node.label.clone()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn spawns_then_reinforces() {
        let mut g = GraphEngine::default();
        let first = g.ingest(&chunk(1, 100, "A", "리텐션을"));
        assert_eq!(spawned(&first), vec!["리텐션"]);

        let second = g.ingest(&chunk(2, 500, "A", "리텐션이"));
        assert!(spawned(&second).is_empty());
        assert!(matches!(
            second[0],
            GraphEvent::NodeUpdate {
                id: 1,
                mentions: 2,
                chunk_id: Some(2),
                ..
            }
        ));
        assert_eq!(g.snapshot().nodes[0].transcript_refs, vec![1, 2]);
    }

    #[test]
    fn links_keywords_spoken_close_together() {
        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 100, "A", "리텐션을"));
        let events = g.ingest(&chunk(2, 600, "A", "대시보드에"));
        let edge = events
            .iter()
            .find_map(|e| match e {
                GraphEvent::EdgeLink { edge } => Some(edge.clone()),
                _ => None,
            })
            .expect("an edge");
        assert_eq!((edge.from, edge.to, edge.kind), (2, 1, EdgeKind::Relates));

        // Outside the window nothing is linked.
        let late = g.ingest(&chunk(3, 60_000, "A", "안드로이드"));
        assert!(!late.iter().any(|e| matches!(e, GraphEvent::EdgeLink { .. })));
    }

    #[test]
    fn stance_cue_marks_cross_turn_edges() {
        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 100, "A", "체크리스트를"));
        let events = g.ingest(&chunk(2, 600, "B", "하지만 동기화"));
        assert!(events.iter().any(|e| matches!(
            e,
            GraphEvent::EdgeLink { edge } if edge.kind == EdgeKind::Contradicts
        )));

        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 100, "A", "체크리스트를"));
        let events = g.ingest(&chunk(2, 600, "B", "동의합니다. 품질이"));
        assert!(events.iter().any(|e| matches!(
            e,
            GraphEvent::EdgeLink { edge } if edge.kind == EdgeKind::Supports
        )));
    }

    #[test]
    fn repeated_co_occurrence_forms_a_cluster() {
        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 100, "A", "결제"));
        g.ingest(&chunk(2, 400, "A", "환불"));
        let events = g.ingest(&chunk(3, 700, "A", "결제"));
        assert!(events.iter().any(|e| matches!(e, GraphEvent::ClusterForm { .. })));
        let snapshot = g.snapshot();
        assert_eq!(snapshot.clusters.len(), 1);
        assert_eq!(snapshot.clusters[0].members, vec![1, 2]);
        assert!(snapshot
            .nodes
            .iter()
            .all(|n| n.cluster == snapshot.nodes[0].cluster));
    }

    #[test]
    fn anchor_with_two_facets_splits() {
        let mut g = GraphEngine::default();
        let mut t = 0;
        let mut id = 0;
        let mut say = |g: &mut GraphEngine, text: &str| {
            t += 300;
            id += 1;
            g.ingest(&chunk(id, t, "A", text))
        };
        say(&mut g, "온보딩을");
        say(&mut g, "온보딩이");
        say(&mut g, "온보딩 퍼널");
        say(&mut g, "온보딩은");
        let events = say(&mut g, "온보딩 튜토리얼");

        let (parent, children) = events
            .iter()
            .find_map(|e| match e {
                GraphEvent::NodeSplit { parent, children } => Some((*parent, children.clone())),
                _ => None,
            })
            .expect("a split");
        assert_eq!(parent, 1);
        let labels: Vec<&str> = children.iter().map(|c| c.label.as_str()).collect();
        // Equal counts: children come out in word order.
        assert_eq!(labels, vec!["온보딩 튜토리얼", "온보딩 퍼널"]);
        assert_eq!(children[0].transcript_refs, vec![5]);
        assert_eq!(children[1].transcript_refs, vec![3]);

        // Children are linked to the parent and share its cluster.
        let snapshot = g.snapshot();
        assert_eq!(snapshot.nodes.len(), 3);
        assert!(snapshot.nodes.iter().all(|n| n.cluster == 1));
        assert_eq!(
            snapshot
                .edges
                .iter()
                .filter(|e| e.kind == EdgeKind::Supports)
                .count(),
            2
        );

        // The phrase now reinforces the child; parent and child never merge.
        let after = say(&mut g, "온보딩 퍼널");
        assert!(spawned(&after).is_empty());
        assert!(!after.iter().any(|e| matches!(e, GraphEvent::NodeMerge { .. })));
        assert_eq!(g.node_count(), 3);
    }

    #[test]
    fn similar_labels_in_one_cluster_merge() {
        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 100, "A", "리텐션"));
        g.ingest(&chunk(2, 400, "A", "리텐션"));
        // Spoken later, outside the link window: a second node spawns with
        // only a lexical edge (similarity 1/3).
        let spawn = g.ingest(&chunk(3, 10_000, "A", "리텐션율"));
        assert_eq!(spawned(&spawn), vec!["리텐션율"]);
        assert_eq!(g.node_count(), 2);

        // The next mention raises the edge to the join weight: same cluster,
        // similar labels, so the two merge.
        let events = g.ingest(&chunk(4, 20_000, "A", "리텐션율"));
        assert!(events.contains(&GraphEvent::NodeMerge { a: 1, b: 2 }));
        let snapshot = g.snapshot();
        assert_eq!(snapshot.nodes.len(), 1);
        assert_eq!(snapshot.nodes[0].label, "리텐션");
        assert_eq!(snapshot.nodes[0].mentions, 4);
        assert_eq!(snapshot.nodes[0].transcript_refs, vec![1, 2, 3, 4]);
        assert!(snapshot.edges.is_empty());
    }

    #[test]
    fn idle_nodes_decay_then_prune() {
        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 0, "A", "설문"));

        assert!(g.tick(39_000).is_empty());
        let first = g.tick(40_000);
        assert_eq!(
            first,
            vec![GraphEvent::Decay {
                t_ms: 40_000,
                nodes: vec![DecayedNode { id: 1, weight: 0.82 }],
            }]
        );

        // 0.82^6 < 0.35, so the sixth decay step prunes instead.
        let rest = g.tick(65_000);
        assert_eq!(
            rest.iter()
                .filter(|e| matches!(e, GraphEvent::Decay { .. }))
                .count(),
            4
        );
        assert_eq!(rest.last(), Some(&GraphEvent::Prune { id: 1 }));
        assert_eq!(g.node_count(), 0);
    }

    #[test]
    fn decisions_are_not_pruned() {
        let mut g = GraphEngine::default();
        let events = g.ingest(&chunk(1, 0, "A", "체크리스트 시안으로 결정하겠습니다."));
        assert!(events.iter().any(|e| matches!(
            e,
            GraphEvent::NodeUpdate {
                kind: NodeKind::Decision,
                ..
            }
        )));
        g.tick(600_000);
        let snapshot = g.snapshot();
        assert!(!snapshot.nodes.is_empty());
        assert!(snapshot.nodes.iter().all(|n| n.kind == NodeKind::Decision));
        assert!(snapshot.nodes.iter().all(|n| n.weight == 0.35));
    }

    #[test]
    fn question_mark_sets_kind_for_the_sentence_only() {
        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 0, "A", "워크스페이스"));
        g.ingest(&chunk(2, 300, "A", "화면과 태블릿"));
        g.ingest(&chunk(3, 600, "A", "서버 비용은"));
        g.ingest(&chunk(4, 900, "A", "얼마나 되죠?"));
        g.ingest(&chunk(5, 1_200, "A", "베타 서버"));
        let snapshot = g.snapshot();
        let kind_of = |label: &str| snapshot.nodes.iter().find(|n| n.label == label).map(|n| n.kind);
        // Only the two nodes nearest to the cue, and nothing after it.
        assert_eq!(kind_of("워크스페이스"), Some(NodeKind::Topic));
        assert_eq!(kind_of("태블릿"), Some(NodeKind::Question));
        assert_eq!(kind_of("서버 비용"), Some(NodeKind::Question));
        assert_eq!(kind_of("베타 서버"), Some(NodeKind::Topic));
    }

    #[test]
    fn pruned_node_takes_its_edges_along() {
        let mut g = GraphEngine::default();
        g.ingest(&chunk(1, 0, "A", "설문"));
        g.ingest(&chunk(2, 300, "A", "인터뷰"));
        assert_eq!(g.edge_count(), 1);
        // Keep one of them alive.
        for i in 0..20 {
            g.ingest(&chunk(3 + i, 10_000 + i * 5_000, "A", "인터뷰"));
        }
        let snapshot = g.snapshot();
        assert_eq!(snapshot.nodes.len(), 1);
        assert_eq!(snapshot.nodes[0].label, "인터뷰");
        assert!(snapshot.edges.is_empty());
    }
}

#[cfg(test)]
mod speaker_tests {
    use super::*;

    #[test]
    fn speaker_names_are_not_keywords() {
        let mut g = GraphEngine::default();
        let say = |g: &mut GraphEngine, id: u64, speaker: &str, text: &str| {
            g.ingest(&TranscriptChunk {
                id,
                t_ms: id * 300,
                speaker: speaker.into(),
                text: text.into(),
                confidence: 1.0,
            })
        };
        say(&mut g, 1, "태호", "대시보드");
        say(&mut g, 2, "지현", "태호 님이 대시보드를");
        let labels: Vec<String> = g.snapshot().nodes.into_iter().map(|n| n.label).collect();
        assert_eq!(labels, vec!["대시보드"]);
    }
}
