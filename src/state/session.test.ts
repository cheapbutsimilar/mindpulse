import { describe, expect, it } from "vitest";
import fixture from "../fixtures/demo-session.json";
import type { Frame, GraphEvent, GraphNode, TranscriptChunk } from "../types";
import {
  applyFrame,
  edgeKey,
  formatClock,
  groupUtterances,
  initialState,
  neighbours,
  searchNodes,
  sessionReducer,
} from "./session";

const frames = fixture as Frame[];

function node(id: number, label: string, extra: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    label,
    kind: "Topic",
    weight: 1,
    cluster: id,
    first_seen_ms: 0,
    last_seen_ms: 0,
    mentions: 1,
    transcript_refs: [id],
    ...extra,
  };
}

function chunk(id: number, speaker = "A", text = "…"): TranscriptChunk {
  return { id, t_ms: id * 300, speaker, text, confidence: 0.9 };
}

function run(events: GraphEvent[][]) {
  return events.reduce(
    (state, evs, i) => applyFrame(state, { chunk: chunk(i + 1), events: evs }),
    initialState,
  );
}

describe("reducer", () => {
  it("spawns nodes and records a spawn effect", () => {
    const state = run([[{ type: "NodeSpawn", node: node(1, "온보딩") }]]);
    expect(state.nodes[1]?.label).toBe("온보딩");
    expect(state.effects).toEqual([{ seq: 1, type: "spawn", id: 1 }]);
    expect(state.chunks).toHaveLength(1);
    expect(state.elapsedMs).toBe(300);
  });

  it("updates a node and appends the transcript ref", () => {
    const state = run([
      [{ type: "NodeSpawn", node: node(1, "온보딩") }],
      [
        {
          type: "NodeUpdate",
          id: 1,
          label: "온보딩",
          weight: 1.6,
          mentions: 2,
          kind: "Decision",
          last_seen_ms: 600,
          chunk_id: 2,
        },
      ],
    ]);
    expect(state.nodes[1]).toMatchObject({ weight: 1.6, mentions: 2, kind: "Decision", transcript_refs: [1, 2] });
    expect(state.effects.at(-1)).toEqual({ seq: 2, type: "pulse", id: 1 });
  });

  it("does not pulse for a kind-only update", () => {
    const state = run([
      [{ type: "NodeSpawn", node: node(1, "온보딩") }],
      [
        {
          type: "NodeUpdate",
          id: 1,
          label: "온보딩",
          weight: 1,
          mentions: 1,
          kind: "Risk",
          last_seen_ms: 0,
          chunk_id: null,
        },
      ],
    ]);
    expect(state.nodes[1]?.transcript_refs).toEqual([1]);
    expect(state.effects).toHaveLength(1);
  });

  it("upserts edges by unordered pair and ignores edges to unknown nodes", () => {
    const state = run([
      [
        { type: "NodeSpawn", node: node(1, "a") },
        { type: "NodeSpawn", node: node(2, "b") },
        { type: "EdgeLink", edge: { from: 2, to: 1, kind: "Relates", weight: 1 } },
        { type: "EdgeLink", edge: { from: 1, to: 2, kind: "Contradicts", weight: 2 } },
        { type: "EdgeLink", edge: { from: 1, to: 9, kind: "Relates", weight: 1 } },
      ],
    ]);
    expect(Object.keys(state.edges)).toEqual([edgeKey(1, 2)]);
    expect(state.edges[edgeKey(2, 1)]).toMatchObject({ kind: "Contradicts", weight: 2 });
  });

  it("applies cluster membership and label", () => {
    const state = run([
      [
        { type: "NodeSpawn", node: node(1, "a") },
        { type: "NodeSpawn", node: node(2, "b") },
        { type: "ClusterForm", cluster: 1, label: "a", members: [1, 2] },
      ],
    ]);
    expect(state.nodes[2]?.cluster).toBe(1);
    expect(state.clusterLabels[1]).toBe("a");
  });

  it("adds split children with a split effect", () => {
    const state = run([
      [{ type: "NodeSpawn", node: node(1, "온보딩") }],
      [
        {
          type: "NodeSplit",
          parent: 1,
          children: [node(2, "온보딩 퍼널", { cluster: 1 }), node(3, "온보딩 튜토리얼", { cluster: 1 })],
        },
      ],
    ]);
    expect(Object.keys(state.nodes)).toEqual(["1", "2", "3"]);
    expect(state.effects.at(-1)).toEqual({ seq: 2, type: "split", parent: 1, children: [2, 3] });
  });

  it("merges: removes the absorbed node and its edges, unions refs", () => {
    const state = run([
      [
        { type: "NodeSpawn", node: node(1, "리텐션", { transcript_refs: [1, 4], first_seen_ms: 500 }) },
        { type: "NodeSpawn", node: node(2, "리텐션율", { transcript_refs: [2, 4], first_seen_ms: 100 }) },
        { type: "NodeSpawn", node: node(3, "지표") },
        { type: "EdgeLink", edge: { from: 2, to: 1, kind: "Relates", weight: 2 } },
        { type: "EdgeLink", edge: { from: 3, to: 2, kind: "Relates", weight: 1 } },
        { type: "NodeMerge", a: 1, b: 2 },
        { type: "EdgeLink", edge: { from: 1, to: 3, kind: "Relates", weight: 1 } },
      ],
    ]);
    expect(state.nodes[2]).toBeUndefined();
    expect(state.nodes[1]).toMatchObject({ transcript_refs: [1, 2, 4], first_seen_ms: 100 });
    expect(Object.keys(state.edges)).toEqual([edgeKey(1, 3)]);
    expect(state.effects.at(-1)).toEqual({ seq: 4, type: "merge", into: 1, absorbed: 2 });
  });

  it("decays weights and prunes nodes with their edges", () => {
    const state = run([
      [
        { type: "NodeSpawn", node: node(1, "a") },
        { type: "NodeSpawn", node: node(2, "b") },
        { type: "EdgeLink", edge: { from: 2, to: 1, kind: "Relates", weight: 1 } },
        { type: "Decay", t_ms: 5000, nodes: [{ id: 1, weight: 0.82 }] },
        { type: "Prune", id: 2 },
      ],
    ]);
    expect(state.nodes[1]?.weight).toBe(0.82);
    expect(state.nodes[2]).toBeUndefined();
    expect(state.edges).toEqual({});
    expect(state.effects.at(-1)).toMatchObject({ type: "prune", id: 2 });
  });

  it("does not mutate the previous state", () => {
    const first = run([[{ type: "NodeSpawn", node: node(1, "a") }]]);
    const snapshot = JSON.stringify(first);
    applyFrame(first, { chunk: chunk(2), events: [{ type: "Prune", id: 1 }] });
    expect(JSON.stringify(first)).toBe(snapshot);
  });

  it("reset clears the graph but keeps the effect counter moving forward", () => {
    const state = run([[{ type: "NodeSpawn", node: node(1, "a") }]]);
    const reset = sessionReducer({ ...state, status: "running" }, { type: "reset" });
    expect(reset.chunks).toEqual([]);
    expect(reset.nodes).toEqual({});
    expect(reset.seq).toBe(state.seq);
    expect(reset.status).toBe("running");
    expect(sessionReducer(reset, { type: "status", status: "paused" }).status).toBe("paused");
  });

  it("caps the effect backlog", () => {
    let state = initialState;
    for (let i = 1; i <= 400; i++) {
      state = applyFrame(state, { chunk: chunk(i), events: [{ type: "NodeSpawn", node: node(i, `n${i}`) }] });
    }
    expect(state.effects).toHaveLength(256);
    expect(state.effects.at(-1)?.seq).toBe(400);
  });
});

describe("frames without a chunk", () => {
  it("apply their events and leave the transcript and clock alone", () => {
    const before = run([[{ type: "NodeSpawn", node: node(1, "a") }], [{ type: "NodeSpawn", node: node(2, "b") }]]);
    const after = applyFrame(before, {
      chunk: null,
      events: [
        { type: "Decay", t_ms: 60_000, nodes: [{ id: 1, weight: 0.5 }] },
        { type: "Prune", id: 2 },
      ],
    });
    expect(after.chunks).toBe(before.chunks);
    expect(after.elapsedMs).toBe(before.elapsedMs);
    expect(after.nodes[1]!.weight).toBe(0.5);
    expect(after.nodes[2]).toBeUndefined();
  });
});

describe("recorded Rust session", () => {
  const final = frames.reduce(applyFrame, initialState);

  it("replays without dangling edges or unknown references", () => {
    expect(final.chunks).toHaveLength(frames.length);
    expect(Object.keys(final.nodes).length).toBeGreaterThan(10);
    for (const edge of Object.values(final.edges)) {
      expect(final.nodes[edge.from]).toBeDefined();
      expect(final.nodes[edge.to]).toBeDefined();
    }
    const chunkIds = new Set(final.chunks.map((c) => c.id));
    for (const n of Object.values(final.nodes)) {
      for (const ref of n.transcript_refs) expect(chunkIds.has(ref)).toBe(true);
    }
  });

  it("contains every kind of visual effect", () => {
    let state = initialState;
    const seen = new Set<string>();
    for (const frame of frames) {
      const before = state.seq;
      state = applyFrame(state, frame);
      for (const effect of state.effects) if (effect.seq > before) seen.add(effect.type);
    }
    expect([...seen].sort()).toEqual(["merge", "prune", "pulse", "spawn", "split"]);
  });
});

describe("selectors", () => {
  it("groups consecutive chunks by speaker", () => {
    const groups = groupUtterances([chunk(1, "A", "a"), chunk(2, "A", "b"), chunk(3, "B", "c"), chunk(4, "A", "d")]);
    expect(groups.map((g) => [g.speaker, g.chunks.length, g.startMs])).toEqual([
      ["A", 2, 300],
      ["B", 1, 900],
      ["A", 1, 1200],
    ]);
  });

  it("searches labels case-insensitively and ignores blank queries", () => {
    const nodes = { 1: node(1, "온보딩 API"), 2: node(2, "가격") };
    expect([...searchNodes(nodes, "api")]).toEqual([1]);
    expect([...searchNodes(nodes, " 가격 ")]).toEqual([2]);
    expect(searchNodes(nodes, "   ").size).toBe(0);
  });

  it("lists neighbours in both directions", () => {
    const edges = {
      [edgeKey(1, 2)]: { from: 2, to: 1, kind: "Relates" as const, weight: 1 },
      [edgeKey(1, 3)]: { from: 1, to: 3, kind: "Supports" as const, weight: 1 },
      [edgeKey(2, 3)]: { from: 3, to: 2, kind: "Relates" as const, weight: 1 },
    };
    expect([...neighbours(edges, 1)].sort()).toEqual([2, 3]);
  });

  it("formats the meeting clock", () => {
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(72_400)).toBe("01:12");
    expect(formatClock(600_000)).toBe("10:00");
  });
});
