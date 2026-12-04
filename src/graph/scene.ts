// The mutable picture behind the canvas: positions, springs and fading
// ghosts. React state says *what* exists; the scene decides *where* it is and
// how it moves. No DOM access here.

import {
  GLOW_MS,
  MERGE_IMPULSE,
  MERGE_MS,
  PARENT_DIP,
  PARENT_SPRING,
  PRUNE_MS,
  PULSE_IMPULSE,
  PULSE_SPRING,
  REDUCED_FADE_MS,
  SPAWN_SPRING,
  SPLIT_KICK,
  type Spring,
  type SpringConfig,
  makeSpring,
  radiusForWeight,
  springAtRest,
  stepSpring,
} from "../render/motion";
import {
  type Body,
  DEFAULT_PARAMS,
  type Link,
  REDUCED_MOTION_PARAMS,
  kineticEnergy,
  step,
} from "../sim/forces";
import type { Effect } from "../state/session";
import type { EdgeKind, GraphEdge, GraphNode, NodeKind } from "../types";

const GOLDEN_ANGLE = 2.399963229728653;
const REST_ENERGY = 0.02;
const MAX_STEPS_PER_FRAME = 4;

export interface SceneNode extends Body {
  id: number;
  label: string;
  kind: NodeKind;
  weight: number;
  /** Radius currently drawn; eases toward the radius for `weight`. */
  radius: number;
  scale: Spring;
  scaleConfig: SpringConfig;
  opacity: number;
  /** Scene time of the spawn, or -1 when there is no glow to draw. */
  glowAt: number;
  /** Set while the line from a split parent is still being drawn. */
  splitFrom: { parent: number; at: number } | null;
}

/** A node that no longer exists and is fading out. */
export interface Ghost {
  mode: "prune" | "merge";
  x: number;
  y: number;
  radius: number;
  kind: NodeKind;
  label: string;
  startedAt: number;
  duration: number;
  /** For merges: the node being merged into. */
  into: number | null;
}

export interface SceneEdge {
  a: SceneNode;
  b: SceneNode;
  kind: EdgeKind;
  weight: number;
}

export interface SceneInput {
  nodes: Record<number, GraphNode>;
  edges: Record<string, GraphEdge>;
  effects: Effect[];
}

export class GraphScene {
  readonly nodes = new Map<number, SceneNode>();
  ghosts: Ghost[] = [];
  edges: SceneEdge[] = [];
  /** Scene clock in milliseconds. */
  time = 0;
  reducedMotion = false;

  private order: SceneNode[] = [];
  private links: Link[] = [];
  private lastSeq = 0;
  private accumulator = 0;
  /** Set by `kick`, cleared once a physics step has run. */
  private stepOwed = false;

  /** Forget everything, e.g. when the meeting restarts. */
  reset(): void {
    this.nodes.clear();
    this.ghosts = [];
    this.edges = [];
    this.order = [];
    this.links = [];
    this.stepOwed = false;
  }

  /** Bring the scene in line with the session state and start animations. */
  sync(input: SceneInput): void {
    const fresh = input.effects.filter((e) => e.seq > this.lastSeq);
    const last = input.effects[input.effects.length - 1];
    if (last) this.lastSeq = Math.max(this.lastSeq, last.seq);

    const spawned = new Set<number>();
    const splitParent = new Map<number, number>();
    for (const effect of fresh) {
      if (effect.type === "spawn") spawned.add(effect.id);
      if (effect.type === "split") {
        for (const child of effect.children) splitParent.set(child, effect.parent);
      }
    }

    // Departures first, while the leaving nodes still have positions.
    for (const effect of fresh) {
      if (effect.type === "merge") this.dismiss(effect.absorbed, "merge", effect.into);
      if (effect.type === "prune") this.dismiss(effect.id, "prune", null);
    }
    for (const id of [...this.nodes.keys()]) {
      if (!input.nodes[id]) this.nodes.delete(id);
    }

    // Arrivals and updates.
    let childIndex = 0;
    for (const node of Object.values(input.nodes)) {
      const existing = this.nodes.get(node.id);
      if (existing) {
        existing.label = node.label;
        existing.kind = node.kind;
        existing.weight = node.weight;
        existing.cluster = node.cluster;
        existing.r = radiusForWeight(node.weight);
        continue;
      }
      const parentId = splitParent.get(node.id);
      const parent = parentId === undefined ? undefined : this.nodes.get(parentId);
      this.nodes.set(
        node.id,
        parent
          ? this.createSplitChild(node, parent, childIndex++)
          : this.createNode(node, input.edges, spawned.has(node.id)),
      );
    }

    for (const effect of fresh) {
      if (effect.type === "pulse" && !spawned.has(effect.id)) {
        this.impulse(effect.id, PULSE_IMPULSE, PULSE_SPRING);
      }
      if (effect.type === "split") this.impulse(effect.parent, -PARENT_DIP, PARENT_SPRING);
    }

    this.order = [...this.nodes.values()];
    const index = new Map<number, number>();
    this.order.forEach((n, i) => index.set(n.id, i));
    this.links = [];
    this.edges = [];
    for (const edge of Object.values(input.edges)) {
      const a = this.nodes.get(edge.from);
      const b = this.nodes.get(edge.to);
      if (!a || !b) continue;
      this.links.push({ source: index.get(a.id)!, target: index.get(b.id)!, weight: edge.weight });
      this.edges.push({ a, b, kind: edge.kind, weight: edge.weight });
    }
  }

  /** Advance physics and animations by `dtMs` of wall time. */
  advance(dtMs: number): void {
    this.time += dtMs;
    const params = this.reducedMotion ? REDUCED_MOTION_PARAMS : DEFAULT_PARAMS;
    const stepMs = params.dt * 1000;
    this.accumulator = Math.min(this.accumulator + dtMs, stepMs * MAX_STEPS_PER_FRAME);
    while (this.accumulator >= stepMs) {
      step(this.order, this.links, params);
      this.accumulator -= stepMs;
      this.stepOwed = false;
    }

    const dt = dtMs / 1000;
    for (const node of this.order) {
      stepSpring(node.scale, node.scaleConfig, dt);
      if (springAtRest(node.scale)) {
        node.scale.value = node.scale.target;
        node.scale.velocity = 0;
      }
      // Radius follows weight over about 300 ms.
      node.radius += (node.r - node.radius) * Math.min(1, dtMs / 300);
      if (Math.abs(node.r - node.radius) < 0.05) node.radius = node.r;
      if (node.opacity < 1) node.opacity = Math.min(1, node.opacity + dtMs / REDUCED_FADE_MS);
      if (node.glowAt >= 0 && this.time - node.glowAt > GLOW_MS) node.glowAt = -1;
      if (node.splitFrom && this.time - node.splitFrom.at > 420) node.splitFrom = null;
    }

    const finished = this.ghosts.filter((g) => this.time - g.startedAt >= g.duration);
    if (finished.length > 0) {
      this.ghosts = this.ghosts.filter((g) => this.time - g.startedAt < g.duration);
      for (const ghost of finished) {
        if (ghost.mode === "merge" && ghost.into !== null) {
          this.impulse(ghost.into, MERGE_IMPULSE, PULSE_SPRING);
        }
      }
    }
  }

  /**
   * Call after changing the layout from outside (releasing a pin, moving a
   * node). The scene then stays active until physics has stepped at least
   * once, however short the next frames are. A resting node has no velocity,
   * so without this a frame shorter than one step would look settled.
   */
  kick(): void {
    this.stepOwed = true;
  }

  /** True while anything on screen is still moving or a step is owed. */
  isActive(): boolean {
    if (this.stepOwed && this.order.length > 0) return true;
    if (this.ghosts.length > 0) return true;
    if (kineticEnergy(this.order) > REST_ENERGY) return true;
    return this.order.some(
      (n) =>
        !springAtRest(n.scale) || n.radius !== n.r || n.opacity < 1 || n.glowAt >= 0 || n.splitFrom !== null,
    );
  }

  /** The topmost node under a world point, with a small tolerance. */
  pick(x: number, y: number, tolerance = 6): SceneNode | null {
    let best: SceneNode | null = null;
    let bestDist = Infinity;
    for (const node of this.order) {
      const dist = Math.hypot(node.x - x, node.y - y);
      if (dist <= node.radius + tolerance && dist < bestDist) {
        best = node;
        bestDist = dist;
      }
    }
    return best;
  }

  list(): readonly SceneNode[] {
    return this.order;
  }

  // ----- internals ----------------------------------------------------------

  private impulse(id: number, amount: number, config: SpringConfig): void {
    const node = this.nodes.get(id);
    if (!node || this.reducedMotion) return;
    node.scaleConfig = config;
    node.scale.target = 1;
    node.scale.value += amount;
  }

  private dismiss(id: number, mode: Ghost["mode"], into: number | null): void {
    const node = this.nodes.get(id);
    if (!node) return;
    this.nodes.delete(id);
    this.ghosts.push({
      mode,
      x: node.x,
      y: node.y,
      radius: node.radius,
      kind: node.kind,
      label: node.label,
      startedAt: this.time,
      duration: this.reducedMotion ? REDUCED_FADE_MS : mode === "merge" ? MERGE_MS : PRUNE_MS,
      into,
    });
  }

  private base(node: GraphNode, x: number, y: number): SceneNode {
    const r = radiusForWeight(node.weight);
    return {
      id: node.id,
      label: node.label,
      kind: node.kind,
      weight: node.weight,
      cluster: node.cluster,
      x,
      y,
      vx: 0,
      vy: 0,
      r,
      radius: r,
      pinned: false,
      scale: this.reducedMotion ? makeSpring(1) : makeSpring(0, 1),
      scaleConfig: SPAWN_SPRING,
      opacity: this.reducedMotion ? 0 : 1,
      glowAt: -1,
      splitFrom: null,
    };
  }

  private createNode(node: GraphNode, edges: Record<string, GraphEdge>, glow: boolean): SceneNode {
    // Start next to the nodes it is linked to, or on a ring around the centre.
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (const edge of Object.values(edges)) {
      const otherId = edge.from === node.id ? edge.to : edge.to === node.id ? edge.from : null;
      const other = otherId === null ? undefined : this.nodes.get(otherId);
      if (other) {
        sx += other.x;
        sy += other.y;
        n += 1;
      }
    }
    const angle = node.id * GOLDEN_ANGLE;
    const reach = n > 0 ? 48 : 80 + ((node.id * 37) % 120);
    const x = (n > 0 ? sx / n : 0) + Math.cos(angle) * reach;
    const y = (n > 0 ? sy / n : 0) + Math.sin(angle) * reach;
    const created = this.base(node, x, y);
    if (glow && !this.reducedMotion) created.glowAt = this.time;
    return created;
  }

  private createSplitChild(node: GraphNode, parent: SceneNode, index: number): SceneNode {
    // Children leave the parent in different directions, away from the centre.
    const outward = Math.atan2(parent.y, parent.x);
    const angle = outward + (index % 2 === 0 ? 1 : -1) * (0.5 + 0.45 * Math.floor(index / 2));
    const child = this.base(node, parent.x + Math.cos(angle) * 4, parent.y + Math.sin(angle) * 4);
    if (!this.reducedMotion) {
      const kick = SPLIT_KICK / 60;
      child.vx = Math.cos(angle) * kick;
      child.vy = Math.sin(angle) * kick;
      child.glowAt = this.time;
      child.splitFrom = { parent: parent.id, at: this.time };
    }
    return child;
  }
}
