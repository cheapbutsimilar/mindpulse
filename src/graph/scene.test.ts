import { describe, expect, it } from "vitest";
import fixture from "../fixtures/demo-session.json";
import { applyFrame, initialState } from "../state/session";
import {
  BREATH_WINDOW_MS,
  DIMMED,
  EMPHASIS_MS,
  MAX_PARTICLES,
  PARENT_PUNCH,
  PARTICLE_MS,
  SPAWN_FROM,
  SPLIT_STAGGER_MS,
  TRACE_MS,
} from "../render/motion";
import type { Frame, GraphNode } from "../types";
import { GraphScene } from "./scene";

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
    transcript_refs: [],
    ...extra,
  };
}

function settle(scene: GraphScene, ms: number) {
  for (let t = 0; t < ms; t += 16) scene.advance(16);
}

describe("GraphScene", () => {
  it("spawns from 0.6 with a spring, a fade and a bloom, then comes to rest", () => {
    const scene = new GraphScene();
    scene.sync({ nodes: { 1: node(1, "a") }, edges: {}, effects: [{ seq: 1, type: "spawn", id: 1 }] });
    const n = scene.nodes.get(1)!;
    expect(n.scale.value).toBe(SPAWN_FROM);
    expect(n.opacity).toBe(0);
    expect(n.bloomAt).toBe(0);
    expect(scene.isActive()).toBe(true);

    let peak = 0;
    for (let t = 0; t < 3000; t += 16) {
      scene.advance(16);
      peak = Math.max(peak, n.scale.value);
    }
    expect(peak).toBeGreaterThan(1.05);
    expect(n.scale.value).toBe(1);
    expect(n.opacity).toBe(1);
    expect(n.bloomAt).toBe(-1);
    // Still breathing: it was mentioned a moment ago.
    expect(scene.breathing.has(1)).toBe(true);
    expect(scene.isActive()).toBe(true);
    settle(scene, BREATH_WINDOW_MS);
    expect(scene.breathing.size).toBe(0);
    expect(scene.isActive()).toBe(false);
  });

  it("lets at most two nodes breathe, the most recently mentioned ones", () => {
    const scene = new GraphScene();
    const nodes = { 1: node(1, "a"), 2: node(2, "b"), 3: node(3, "c") };
    scene.sync({ nodes, edges: {}, effects: [1, 2, 3].map((id) => ({ seq: id, type: "spawn" as const, id })) });
    settle(scene, 1000);
    expect(scene.breathing.size).toBe(2);
    scene.sync({ nodes, edges: {}, effects: [{ seq: 4, type: "pulse", id: 3 }] });
    settle(scene, 100);
    expect(scene.breathing.has(3)).toBe(true);
    expect(scene.breathing.size).toBe(2);
  });

  it("holds split children on the parent and releases them one by one, outward", () => {
    const scene = new GraphScene();
    scene.sync({ nodes: { 1: node(1, "p") }, edges: {}, effects: [{ seq: 1, type: "spawn", id: 1 }] });
    settle(scene, 2000);
    const parent = scene.nodes.get(1)!;
    scene.sync({
      nodes: { 1: node(1, "p"), 2: node(2, "p a", { cluster: 1 }), 3: node(3, "p b", { cluster: 1 }) },
      edges: { "1-2": { from: 2, to: 1, kind: "Supports", weight: 1 } },
      effects: [{ seq: 2, type: "split", parent: 1, children: [2, 3] }],
    });
    const first = scene.nodes.get(2)!;
    const second = scene.nodes.get(3)!;
    // The parent punches outward.
    expect(parent.scale.value).toBeCloseTo(1 + PARENT_PUNCH);
    expect(first.held).not.toBeNull();
    expect(second.held).not.toBeNull();
    expect(scene.pick(parent.x, parent.y)?.id).toBe(1);

    // First frame: the first child is released with its kick, the second waits.
    scene.advance(16);
    expect(first.held).toBeNull();
    expect(Math.hypot(first.vx, first.vy)).toBeGreaterThan(1);
    expect(first.bloomAt).toBeGreaterThanOrEqual(0);
    expect(second.held).not.toBeNull();
    expect([second.x, second.y]).toEqual([parent.x, parent.y]);
    expect(second.opacity).toBe(0);

    settle(scene, SPLIT_STAGGER_MS + 16);
    expect(second.held).toBeNull();

    // The edge to the parent is drawn from the parent, which was there first.
    const edge = scene.edges[0]!;
    expect(edge.a.id).toBe(1);
    expect(edge.b.id).toBe(2);

    settle(scene, 4000);
    expect(Math.hypot(first.x - parent.x, first.y - parent.y)).toBeGreaterThan(30);
    expect(Math.hypot(second.x - parent.x, second.y - parent.y)).toBeGreaterThan(30);
  });

  it("turns merged and pruned nodes into ghosts that expire", () => {
    const scene = new GraphScene();
    scene.sync({
      nodes: { 1: node(1, "a"), 2: node(2, "b"), 3: node(3, "c") },
      edges: {},
      effects: [],
    });
    settle(scene, 2000);
    scene.sync({
      nodes: { 1: node(1, "a") },
      edges: {},
      effects: [
        { seq: 1, type: "merge", into: 1, absorbed: 2 },
        { seq: 2, type: "prune", id: 3 },
      ],
    });
    expect([...scene.nodes.keys()]).toEqual([1]);
    expect(scene.ghosts.map((g) => g.mode)).toEqual(["merge", "prune"]);
    // The survivor leans towards the node it is absorbing.
    const survivor = scene.nodes.get(1)!;
    const ghost = scene.ghosts[0]!;
    const towards = (ghost.x - survivor.x) * survivor.vx + (ghost.y - survivor.y) * survivor.vy;
    expect(towards).toBeGreaterThan(0);

    settle(scene, 440);
    // The merge has landed: impulse and ring echo on the survivor, the prune is still fading.
    expect(scene.ghosts.map((g) => g.mode)).toEqual(["prune"]);
    expect(survivor.scale.value).not.toBe(1);
    expect(scene.echoes.map((e) => e.node)).toEqual([1]);
    settle(scene, 2000);
    expect(scene.ghosts).toEqual([]);
    expect(scene.echoes).toEqual([]);
    expect(scene.isActive()).toBe(false);
  });

  it("applies each effect only once", () => {
    const scene = new GraphScene();
    const input = { nodes: { 1: node(1, "a") }, edges: {}, effects: [{ seq: 1, type: "spawn" as const, id: 1 }] };
    scene.sync(input);
    settle(scene, 3000);
    scene.sync({ ...input, effects: [...input.effects, { seq: 2, type: "pulse", id: 1 }] });
    const after = scene.nodes.get(1)!.scale.value;
    expect(after).toBeCloseTo(1.1, 6);
    scene.sync({ ...input, effects: [...input.effects, { seq: 2, type: "pulse", id: 1 }] });
    expect(scene.nodes.get(1)!.scale.value).toBe(after);
  });

  it("traces a new edge from the older node and sends one light when it is confirmed again", () => {
    const scene = new GraphScene();
    scene.sync({ nodes: { 1: node(1, "a") }, edges: {}, effects: [] });
    settle(scene, 500);
    const link = (weight: number) => ({ "1-2": { from: 2, to: 1, kind: "Relates" as const, weight } });
    scene.sync({ nodes: { 1: node(1, "a"), 2: node(2, "b") }, edges: link(1), effects: [] });
    const edge = scene.edges[0]!;
    expect([edge.a.id, edge.b.id]).toEqual([1, 2]);
    expect(scene.traceProgress(edge)).toBe(0);
    settle(scene, TRACE_MS / 2);
    expect(scene.traceProgress(edge)).toBeGreaterThan(0.3);
    expect(scene.traceProgress(edge)).toBeLessThan(0.8);
    settle(scene, TRACE_MS);
    expect(scene.traceProgress(edge)).toBe(1);
    expect(edge.bornAt).toBe(-1);
    expect(scene.particles).toEqual([]);

    // Same weight: nothing. Higher weight: one particle, from the edge's "from" (node 2) to node 1.
    scene.sync({ nodes: { 1: node(1, "a"), 2: node(2, "b") }, edges: link(1), effects: [] });
    expect(scene.particles).toEqual([]);
    scene.sync({ nodes: { 1: node(1, "a"), 2: node(2, "b") }, edges: link(1.5), effects: [] });
    expect(scene.particles.length).toBe(1);
    expect(scene.particles[0]!.reverse).toBe(true);
    expect(scene.edges[0]).toBe(edge);
    // Not a second one while the first is still travelling.
    scene.sync({ nodes: { 1: node(1, "a"), 2: node(2, "b") }, edges: link(2), effects: [] });
    expect(scene.particles.length).toBe(1);
    settle(scene, PARTICLE_MS + 16);
    expect(scene.particles).toEqual([]);
  });

  it("never runs more particles than the cap", () => {
    const scene = new GraphScene();
    const nodes: Record<number, GraphNode> = {};
    for (let i = 1; i <= 14; i++) nodes[i] = node(i, `n${i}`);
    const edges = (weight: number) =>
      Object.fromEntries(
        Array.from({ length: 13 }, (_, i) => [`1-${i + 2}`, { from: 1, to: i + 2, kind: "Relates" as const, weight }]),
      );
    scene.sync({ nodes, edges: edges(1), effects: [] });
    settle(scene, 600);
    scene.sync({ nodes, edges: edges(2), effects: [] });
    expect(scene.particles.length).toBe(MAX_PARTICLES);
  });

  it("highlights the hovered node's neighbourhood and dims the rest, with easing", () => {
    const scene = new GraphScene();
    const nodes = { 1: node(1, "a"), 2: node(2, "b"), 3: node(3, "c"), 4: node(4, "d") };
    const edges = {
      "1-2": { from: 1, to: 2, kind: "Relates" as const, weight: 1 },
      "2-3": { from: 2, to: 3, kind: "Relates" as const, weight: 1 },
    };
    scene.sync({ nodes, edges, effects: [] });
    settle(scene, 8000);
    expect(scene.isActive()).toBe(false);

    scene.setHighlight({ hoverId: 1, selectedId: null, searchHits: null });
    expect(scene.isActive()).toBe(true);
    scene.advance(EMPHASIS_MS / 2);
    const far = scene.nodes.get(3)!;
    expect(far.emphasis).toBeLessThan(1);
    expect(far.emphasis).toBeGreaterThan(DIMMED);
    settle(scene, EMPHASIS_MS + 32);
    expect(scene.nodes.get(1)!.emphasis).toBe(1);
    expect(scene.nodes.get(1)!.lift).toBe(1);
    expect(scene.nodes.get(2)!.emphasis).toBe(1);
    expect(scene.nodes.get(2)!.lift).toBe(0);
    expect(far.emphasis).toBe(DIMMED);
    expect(scene.nodes.get(4)!.emphasis).toBe(DIMMED);
    const [near, beyond] = scene.edges;
    expect(near!.emphasis).toBe(1);
    expect(beyond!.emphasis).toBe(DIMMED);
    expect(scene.isActive()).toBe(false);

    // A selection keeps its own highlight while another node is hovered.
    scene.setHighlight({ hoverId: 3, selectedId: 1, searchHits: null });
    settle(scene, EMPHASIS_MS + 32);
    expect(scene.nodes.get(1)!.emphasis).toBe(1);
    expect(scene.nodes.get(3)!.emphasis).toBe(1);
    expect(scene.nodes.get(4)!.emphasis).toBe(DIMMED);

    // Search dims everything that does not match.
    scene.setHighlight({ hoverId: null, selectedId: null, searchHits: new Set([4]) });
    settle(scene, EMPHASIS_MS + 32);
    expect(scene.nodes.get(4)!.emphasis).toBe(1);
    expect(scene.nodes.get(1)!.emphasis).toBe(DIMMED);

    scene.setHighlight({ hoverId: null, selectedId: null, searchHits: null });
    settle(scene, EMPHASIS_MS + 32);
    expect(scene.list().every((n) => n.emphasis === 1 && n.lift === 0)).toBe(true);
  });

  it("skips springs and glows with reduced motion", () => {
    const scene = new GraphScene();
    scene.reducedMotion = true;
    scene.sync({ nodes: { 1: node(1, "a") }, edges: {}, effects: [{ seq: 1, type: "spawn", id: 1 }] });
    const n = scene.nodes.get(1)!;
    expect(n.scale.value).toBe(1);
    expect(n.bloomAt).toBe(-1);
    expect(n.opacity).toBe(0);
    settle(scene, 200);
    expect(n.opacity).toBe(1);
    expect(scene.breathing.size).toBe(0);

    // Edges fade in instead of tracing, splits do not stagger, nothing travels.
    scene.sync({
      nodes: { 1: node(1, "a"), 2: node(2, "a b") },
      edges: { "1-2": { from: 1, to: 2, kind: "Supports", weight: 1 } },
      effects: [{ seq: 2, type: "split", parent: 1, children: [2] }],
    });
    expect(scene.nodes.get(2)!.held).toBeNull();
    expect(scene.traceProgress(scene.edges[0]!)).toBe(1);
    expect(scene.edges[0]!.opacity).toBe(0);
    scene.sync({
      nodes: { 1: node(1, "a"), 2: node(2, "a b") },
      edges: { "1-2": { from: 1, to: 2, kind: "Supports", weight: 2 } },
      effects: [],
    });
    expect(scene.particles).toEqual([]);
    settle(scene, 200);
    expect(scene.edges[0]!.opacity).toBe(1);
  });

  it("picks the node under a point and leaves pinned nodes in place", () => {
    const scene = new GraphScene();
    scene.sync({ nodes: { 1: node(1, "a"), 2: node(2, "b") }, edges: {}, effects: [] });
    settle(scene, 1500);
    const a = scene.nodes.get(1)!;
    expect(scene.pick(a.x + 3, a.y)?.id).toBe(1);
    expect(scene.pick(a.x + 5000, a.y)).toBeNull();
    a.pinned = true;
    const { x, y } = a;
    settle(scene, 500);
    expect([a.x, a.y]).toEqual([x, y]);
  });

  it("plays the whole recorded meeting without losing track of nodes", () => {
    const scene = new GraphScene();
    let state = initialState;
    for (const frame of frames) {
      state = applyFrame(state, frame);
      scene.sync(state);
      scene.advance(16);
      expect(scene.nodes.size).toBe(Object.keys(state.nodes).length);
    }
    for (const n of scene.list()) {
      expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
    }
    expect(scene.edges).toHaveLength(Object.keys(state.edges).length);
  });

  describe("releasing a pin in a settled layout", () => {
    // Two nodes at rest, one of them pinned far from where physics wants it.
    function settledWithPin() {
      const scene = new GraphScene();
      scene.sync({
        nodes: { 1: node(1, "a"), 2: node(2, "b") },
        edges: {},
        effects: [
          { seq: 1, type: "spawn", id: 1 },
          { seq: 2, type: "spawn", id: 2 },
        ],
      });
      settle(scene, 6000);
      const pinned = scene.nodes.get(1)!;
      pinned.pinned = true;
      pinned.x += 600;
      pinned.vx = 0;
      pinned.vy = 0;
      scene.kick();
      settle(scene, 20000);
      expect(scene.isActive()).toBe(false);
      return { scene, pinned };
    }

    it("stays active through frames shorter than one physics step", () => {
      const { scene, pinned } = settledWithPin();
      const x = pinned.x;
      pinned.pinned = false;
      scene.kick();

      // What a render loop can see right after waking: a frame with almost
      // no time in it, too short for a physics step.
      scene.advance(0);
      expect(pinned.x).toBe(x);
      expect(scene.isActive()).toBe(true);
      scene.advance(0);
      expect(scene.isActive()).toBe(true);

      // Run the way the render loop does: stop as soon as the scene is idle.
      let frames = 0;
      while (scene.isActive() && frames < 5000) {
        scene.advance(4);
        frames++;
      }
      expect(frames).toBeGreaterThan(10);
      expect(frames).toBeLessThan(5000);
      expect(Math.abs(pinned.x - x)).toBeGreaterThan(50);
    });

    it("would look settled after a short frame without the kick", () => {
      const { scene, pinned } = settledWithPin();
      pinned.pinned = false;
      scene.advance(0);
      expect(scene.isActive()).toBe(false);
    });

    it("owes nothing once a step has run, and nothing on an empty scene", () => {
      const { scene } = settledWithPin();
      scene.kick();
      expect(scene.isActive()).toBe(true);
      scene.advance(17);
      scene.advance(17);
      expect(scene.isActive()).toBe(false);

      const empty = new GraphScene();
      empty.kick();
      expect(empty.isActive()).toBe(false);
    });
  });
});
