import { describe, expect, it } from "vitest";
import fixture from "../fixtures/demo-session.json";
import { applyFrame, initialState } from "../state/session";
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
  it("spawns with a spring from zero and a glow, then comes to rest", () => {
    const scene = new GraphScene();
    scene.sync({ nodes: { 1: node(1, "a") }, edges: {}, effects: [{ seq: 1, type: "spawn", id: 1 }] });
    const n = scene.nodes.get(1)!;
    expect(n.scale.value).toBe(0);
    expect(n.glowAt).toBe(0);
    expect(scene.isActive()).toBe(true);

    let peak = 0;
    for (let t = 0; t < 3000; t += 16) {
      scene.advance(16);
      peak = Math.max(peak, n.scale.value);
    }
    expect(peak).toBeGreaterThan(1.1);
    expect(n.scale.value).toBe(1);
    expect(n.glowAt).toBe(-1);
    expect(scene.isActive()).toBe(false);
  });

  it("starts split children at the parent and pushes them outward", () => {
    const scene = new GraphScene();
    scene.sync({ nodes: { 1: node(1, "p") }, edges: {}, effects: [{ seq: 1, type: "spawn", id: 1 }] });
    settle(scene, 2000);
    const parent = scene.nodes.get(1)!;
    scene.sync({
      nodes: { 1: node(1, "p"), 2: node(2, "p a", { cluster: 1 }), 3: node(3, "p b", { cluster: 1 }) },
      edges: {},
      effects: [{ seq: 2, type: "split", parent: 1, children: [2, 3] }],
    });
    for (const id of [2, 3]) {
      const child = scene.nodes.get(id)!;
      expect(Math.hypot(child.x - parent.x, child.y - parent.y)).toBeLessThan(5);
      expect(Math.hypot(child.vx, child.vy)).toBeGreaterThan(3);
      expect(child.splitFrom?.parent).toBe(1);
    }
    expect(parent.scale.value).toBeLessThan(1);
    settle(scene, 4000);
    expect(Math.hypot(scene.nodes.get(2)!.x - parent.x, scene.nodes.get(2)!.y - parent.y)).toBeGreaterThan(30);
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
    settle(scene, 440);
    // The merge has landed: the survivor gets its impulse, the prune is still fading.
    expect(scene.ghosts.map((g) => g.mode)).toEqual(["prune"]);
    expect(scene.nodes.get(1)!.scale.value).not.toBe(1);
    settle(scene, 2000);
    expect(scene.ghosts).toEqual([]);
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

  it("skips springs and glows with reduced motion", () => {
    const scene = new GraphScene();
    scene.reducedMotion = true;
    scene.sync({ nodes: { 1: node(1, "a") }, edges: {}, effects: [{ seq: 1, type: "spawn", id: 1 }] });
    const n = scene.nodes.get(1)!;
    expect(n.scale.value).toBe(1);
    expect(n.glowAt).toBe(-1);
    expect(n.opacity).toBe(0);
    settle(scene, 200);
    expect(n.opacity).toBe(1);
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
