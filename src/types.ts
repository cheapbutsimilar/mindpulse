// Mirrors the JSON that mindpulse-core emits. Keep in sync with
// crates/mindpulse-core/src/{chunk,graph,session}.rs.

export type NodeKind = "Topic" | "Question" | "Risk" | "Action" | "Decision";
export type EdgeKind = "Relates" | "Supports" | "Contradicts";

export interface TranscriptChunk {
  id: number;
  t_ms: number;
  speaker: string;
  text: string;
  confidence: number;
}

export interface GraphNode {
  id: number;
  label: string;
  kind: NodeKind;
  weight: number;
  cluster: number;
  first_seen_ms: number;
  last_seen_ms: number;
  mentions: number;
  transcript_refs: number[];
}

export interface GraphEdge {
  from: number;
  to: number;
  kind: EdgeKind;
  weight: number;
}

export type GraphEvent =
  | { type: "NodeSpawn"; node: GraphNode }
  | {
      type: "NodeUpdate";
      id: number;
      label: string;
      weight: number;
      mentions: number;
      kind: NodeKind;
      last_seen_ms: number;
      chunk_id: number | null;
    }
  | { type: "EdgeLink"; edge: GraphEdge }
  | { type: "ClusterForm"; cluster: number; label: string; members: number[] }
  | { type: "NodeSplit"; parent: number; children: GraphNode[] }
  | { type: "NodeMerge"; a: number; b: number }
  | { type: "Decay"; t_ms: number; nodes: { id: number; weight: number }[] }
  | { type: "Prune"; id: number };

export interface Frame {
  /** `null` for events caused by the clock alone: decay and pruning during silence. */
  chunk: TranscriptChunk | null;
  events: GraphEvent[];
}

export type SessionStatus = "idle" | "running" | "paused" | "ended";

export interface SourceInfo {
  id: string;
  name: string;
  available: boolean;
  /** Why the source is disabled, in the user's language. */
  reason: string | null;
}
