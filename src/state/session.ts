import type { Frame, GraphEdge, GraphEvent, GraphNode, SessionStatus, TranscriptChunk } from "../types";

/** A one-shot visual cue for the canvas, derived from a graph event. */
export type Effect =
  | { seq: number; type: "spawn"; id: number }
  | { seq: number; type: "pulse"; id: number }
  | { seq: number; type: "split"; parent: number; children: number[] }
  | { seq: number; type: "merge"; into: number; absorbed: number }
  | { seq: number; type: "prune"; id: number };

type EffectInput = Effect extends infer E ? (E extends Effect ? Omit<E, "seq"> : never) : never;

export interface SessionState {
  status: SessionStatus;
  chunks: TranscriptChunk[];
  nodes: Record<number, GraphNode>;
  /** Keyed by {@link edgeKey}. */
  edges: Record<string, GraphEdge>;
  clusterLabels: Record<number, string>;
  effects: Effect[];
  seq: number;
  /** Timestamp of the latest chunk. */
  elapsedMs: number;
}

export type SessionAction =
  | { type: "frame"; frame: Frame }
  | { type: "reset" }
  | { type: "status"; status: SessionStatus };

const MAX_EFFECTS = 256;

export const initialState: SessionState = {
  status: "idle",
  chunks: [],
  nodes: {},
  edges: {},
  clusterLabels: {},
  effects: [],
  seq: 0,
  elapsedMs: 0,
};

export function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function withoutNode(edges: Record<string, GraphEdge>, id: number): Record<string, GraphEdge> {
  const next: Record<string, GraphEdge> = {};
  for (const [key, edge] of Object.entries(edges)) {
    if (edge.from !== id && edge.to !== id) next[key] = edge;
  }
  return next;
}

interface Draft {
  nodes: Record<number, GraphNode>;
  edges: Record<string, GraphEdge>;
  clusterLabels: Record<number, string>;
  effects: EffectInput[];
}

/** Apply one graph event. Events about unknown nodes are ignored. */
export function applyEvent(draft: Draft, event: GraphEvent): void {
  switch (event.type) {
    case "NodeSpawn": {
      draft.nodes[event.node.id] = event.node;
      draft.effects.push({ type: "spawn", id: event.node.id });
      break;
    }
    case "NodeUpdate": {
      const node = draft.nodes[event.id];
      if (!node) break;
      draft.nodes[event.id] = {
        ...node,
        label: event.label,
        weight: event.weight,
        mentions: event.mentions,
        kind: event.kind,
        last_seen_ms: event.last_seen_ms,
        transcript_refs:
          event.chunk_id === null ? node.transcript_refs : [...node.transcript_refs, event.chunk_id],
      };
      if (event.chunk_id !== null) draft.effects.push({ type: "pulse", id: event.id });
      break;
    }
    case "EdgeLink": {
      const { edge } = event;
      if (!draft.nodes[edge.from] || !draft.nodes[edge.to]) break;
      draft.edges[edgeKey(edge.from, edge.to)] = edge;
      break;
    }
    case "ClusterForm": {
      for (const id of event.members) {
        const node = draft.nodes[id];
        if (node && node.cluster !== event.cluster) {
          draft.nodes[id] = { ...node, cluster: event.cluster };
        }
      }
      draft.clusterLabels[event.cluster] = event.label;
      break;
    }
    case "NodeSplit": {
      if (!draft.nodes[event.parent]) break;
      for (const child of event.children) draft.nodes[child.id] = child;
      draft.effects.push({
        type: "split",
        parent: event.parent,
        children: event.children.map((c) => c.id),
      });
      break;
    }
    case "NodeMerge": {
      const survivor = draft.nodes[event.a];
      const gone = draft.nodes[event.b];
      if (!survivor || !gone) break;
      const refs = Array.from(new Set([...survivor.transcript_refs, ...gone.transcript_refs])).sort(
        (x, y) => x - y,
      );
      draft.nodes[event.a] = {
        ...survivor,
        first_seen_ms: Math.min(survivor.first_seen_ms, gone.first_seen_ms),
        transcript_refs: refs,
      };
      delete draft.nodes[event.b];
      draft.edges = withoutNode(draft.edges, event.b);
      draft.effects.push({ type: "merge", into: event.a, absorbed: event.b });
      break;
    }
    case "Decay": {
      for (const { id, weight } of event.nodes) {
        const node = draft.nodes[id];
        if (node) draft.nodes[id] = { ...node, weight };
      }
      break;
    }
    case "Prune": {
      if (!draft.nodes[event.id]) break;
      delete draft.nodes[event.id];
      draft.edges = withoutNode(draft.edges, event.id);
      draft.effects.push({ type: "prune", id: event.id });
      break;
    }
  }
}

export function applyFrame(state: SessionState, frame: Frame): SessionState {
  const draft: Draft = {
    nodes: { ...state.nodes },
    edges: { ...state.edges },
    clusterLabels: { ...state.clusterLabels },
    effects: [],
  };
  for (const event of frame.events) applyEvent(draft, event);

  let seq = state.seq;
  const added = draft.effects.map((effect) => ({ ...effect, seq: ++seq }) as Effect);
  return {
    ...state,
    chunks: frame.chunk ? [...state.chunks, frame.chunk] : state.chunks,
    nodes: draft.nodes,
    edges: draft.edges,
    clusterLabels: draft.clusterLabels,
    effects: [...state.effects, ...added].slice(-MAX_EFFECTS),
    seq,
    elapsedMs: frame.chunk ? frame.chunk.t_ms : state.elapsedMs,
  };
}

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case "frame":
      return applyFrame(state, action.frame);
    case "reset":
      // Keep counting so the canvas can tell old effects from new ones.
      return { ...initialState, status: state.status, seq: state.seq };
    case "status":
      return state.status === action.status ? state : { ...state, status: action.status };
  }
}

// ----- selectors -----------------------------------------------------------

export interface Utterance {
  speaker: string;
  startMs: number;
  chunks: TranscriptChunk[];
}

/** Group consecutive chunks by speaker. */
export function groupUtterances(chunks: TranscriptChunk[]): Utterance[] {
  const out: Utterance[] = [];
  for (const chunk of chunks) {
    const last = out[out.length - 1];
    if (last && last.speaker === chunk.speaker) {
      last.chunks.push(chunk);
    } else {
      out.push({ speaker: chunk.speaker, startMs: chunk.t_ms, chunks: [chunk] });
    }
  }
  return out;
}

/** Ids of nodes whose label contains the query, ignoring case. */
export function searchNodes(nodes: Record<number, GraphNode>, query: string): Set<number> {
  const q = query.trim().toLowerCase();
  const hits = new Set<number>();
  if (!q) return hits;
  for (const node of Object.values(nodes)) {
    if (node.label.toLowerCase().includes(q)) hits.add(node.id);
  }
  return hits;
}

/** Ids of nodes directly linked to `id`. */
export function neighbours(edges: Record<string, GraphEdge>, id: number): Set<number> {
  const out = new Set<number>();
  for (const edge of Object.values(edges)) {
    if (edge.from === id) out.add(edge.to);
    else if (edge.to === id) out.add(edge.from);
  }
  return out;
}

export function formatClock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
