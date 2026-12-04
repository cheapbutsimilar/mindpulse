// The mutable picture behind the canvas: positions, springs, fading ghosts and
// every running animation. React state says *what* exists; the scene decides
// *where* it is and how it moves. No DOM access here, so all of it is tested.

import {
  BLOOM_MS,
  DIMMED,
  ECHO_MS,
  EMPHASIS_MS,
  MAX_PARTICLES,
  MERGE_IMPULSE,
  MERGE_MS,
  MERGE_PULL,
  PARENT_PUNCH,
  PARENT_SPRING,
  PARTICLE_MS,
  PRUNE_MS,
  PULSE_IMPULSE,
  PULSE_SPRING,
  REDUCED_FADE_MS,
  SPAWN_FROM,
  SPAWN_SPRING,
  SPLIT_KICK,
  type Spring,
  type SpringConfig,
  TRACE_MS,
  makeSpring,
  pickBreathing,
  radiusForWeight,
  springAtRest,
  staggerDelay,
  stepSpring,
  toward,
} from "../render/motion";
import {
  type Body,
  DEFAULT_PARAMS,
  type Link,
  REDUCED_MOTION_PARAMS,
  kineticEnergy,
  step,
} from "../sim/forces";
import { type Effect, edgeKey } from "../state/session";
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
  /** Scene time the spawn bloom started, or -1 when there is none to draw. */
  bloomAt: number;
  /** Scene time of the last spawn or mention, or -1. Drives the breathing. */
  touchedAt: number;
  /** 1 inside the highlighted subgraph, {@link DIMMED} outside. Eased. */
  emphasis: number;
  /** 0 at rest, 1 while hovered or selected. Eased. */
  lift: number;
  /**
   * A split child that has not left its parent yet. It stays on the parent,
   * invisible and outside the physics, until `at`.
   */
  held: { parent: SceneNode; at: number; angle: number } | null;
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
  key: string;
  /** The end the edge is drawn from: the node that was there first. */
  a: SceneNode;
  b: SceneNode;
  kind: EdgeKind;
  weight: number;
  /** Scene time the trace starts, or -1 when the edge is fully drawn. */
  bornAt: number;
  /** Fades in with reduced motion instead of tracing. */
  opacity: number;
  /** Eased like a node's emphasis. */
  emphasis: number;
}

/** A light travelling once along an edge. */
export interface Particle {
  edge: SceneEdge;
  startedAt: number;
  /** True when it travels from `edge.b` to `edge.a`. */
  reverse: boolean;
}

/** The ring left behind where a merge landed. */
export interface Echo {
  node: number;
  kind: NodeKind;
  startedAt: number;
}

export interface SceneInput {
  nodes: Record<number, GraphNode>;
  edges: Record<string, GraphEdge>;
  effects: Effect[];
}

export interface Highlight {
  hoverId: number | null;
  selectedId: number | null;
  searchHits: ReadonlySet<number> | null;
}

const NO_HIGHLIGHT: Highlight = { hoverId: null, selectedId: null, searchHits: null };

export class GraphScene {
  readonly nodes = new Map<number, SceneNode>();
  ghosts: Ghost[] = [];
  edges: SceneEdge[] = [];
  particles: Particle[] = [];
  echoes: Echo[] = [];
  /** Ids of the nodes that breathe right now. At most two. */
  breathing: ReadonlySet<number> = new Set();
  /** Scene clock in milliseconds. */
  time = 0;
  reducedMotion = false;

  private order: SceneNode[] = [];
  /** Nodes that take part in the physics: everything that is not held. */
  private bodies: SceneNode[] = [];
  private links: Link[] = [];
  private edgeMap = new Map<string, SceneEdge>();
  private lastSeq = 0;
  private accumulator = 0;
  /** Set by `kick`, cleared once a physics step has run. */
  private stepOwed = false;
  private highlight: Highlight = NO_HIGHLIGHT;
  /** The node the highlight is centred on, and its 1-hop neighbours. */
  private activeId: number | null = null;
  private related: ReadonlySet<number> = new Set();

  /** Forget everything, e.g. when the meeting restarts. */
  reset(): void {
    this.nodes.clear();
    this.ghosts = [];
    this.edges = [];
    this.particles = [];
    this.echoes = [];
    this.breathing = new Set();
    this.order = [];
    this.bodies = [];
    this.links = [];
    this.edgeMap.clear();
    this.stepOwed = false;
    this.refreshHighlight();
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
    const arrived = new Set<number>();
    const childIndex = new Map<number, number>();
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
      arrived.add(node.id);
      const parentId = splitParent.get(node.id);
      const parent = parentId === undefined ? undefined : this.nodes.get(parentId);
      if (parent) {
        const index = childIndex.get(parent.id) ?? 0;
        childIndex.set(parent.id, index + 1);
        this.nodes.set(node.id, this.createSplitChild(node, parent, index));
      } else {
        this.nodes.set(node.id, this.createNode(node, input.edges, spawned.has(node.id)));
      }
    }

    for (const effect of fresh) {
      if (effect.type === "pulse" && !spawned.has(effect.id)) {
        this.impulse(effect.id, PULSE_IMPULSE, PULSE_SPRING);
        const node = this.nodes.get(effect.id);
        if (node) node.touchedAt = this.time;
      }
      if (effect.type === "split") this.impulse(effect.parent, PARENT_PUNCH, PARENT_SPRING);
    }

    this.order = [...this.nodes.values()];
    this.syncEdges(input.edges, arrived);
    this.rebuildPhysics();
    this.refreshHighlight();
  }

  /** Tell the scene what is hovered, selected and searched for. */
  setHighlight(highlight: Highlight): void {
    this.highlight = highlight;
    this.refreshHighlight();
  }

  /** Advance physics and animations by `dtMs` of wall time. */
  advance(dtMs: number): void {
    this.time += dtMs;
    this.releaseHeld();

    const params = this.reducedMotion ? REDUCED_MOTION_PARAMS : DEFAULT_PARAMS;
    const stepMs = params.dt * 1000;
    this.accumulator = Math.min(this.accumulator + dtMs, stepMs * MAX_STEPS_PER_FRAME);
    while (this.accumulator >= stepMs) {
      step(this.bodies, this.links, params);
      this.accumulator -= stepMs;
      this.stepOwed = false;
    }

    const dt = dtMs / 1000;
    const fade = this.reducedMotion ? REDUCED_FADE_MS : EMPHASIS_MS;
    for (const node of this.order) {
      if (node.held) {
        // Ride along with the parent until it is this child's turn.
        node.x = node.held.parent.x;
        node.y = node.held.parent.y;
        continue;
      }
      stepSpring(node.scale, node.scaleConfig, dt);
      if (springAtRest(node.scale)) {
        node.scale.value = node.scale.target;
        node.scale.velocity = 0;
      }
      // Radius follows weight over about 300 ms.
      node.radius += (node.r - node.radius) * Math.min(1, dtMs / 300);
      if (Math.abs(node.r - node.radius) < 0.05) node.radius = node.r;
      if (node.opacity < 1) node.opacity = Math.min(1, node.opacity + dtMs / REDUCED_FADE_MS);
      if (node.bloomAt >= 0 && this.time - node.bloomAt > BLOOM_MS) node.bloomAt = -1;
      node.emphasis = toward(node.emphasis, this.nodeEmphasis(node.id), dtMs * (1 - DIMMED), fade);
      node.lift = toward(node.lift, this.isLifted(node.id) ? 1 : 0, dtMs, fade);
    }

    for (const edge of this.edges) {
      if (edge.bornAt >= 0 && this.time - edge.bornAt >= TRACE_MS) edge.bornAt = -1;
      if (edge.opacity < 1) edge.opacity = Math.min(1, edge.opacity + dtMs / REDUCED_FADE_MS);
      edge.emphasis = toward(edge.emphasis, this.edgeEmphasis(edge), dtMs * (1 - DIMMED), fade);
    }

    if (this.particles.length > 0) {
      this.particles = this.particles.filter((p) => this.time - p.startedAt < PARTICLE_MS);
    }
    if (this.echoes.length > 0) {
      this.echoes = this.echoes.filter((e) => this.time - e.startedAt < ECHO_MS && this.nodes.has(e.node));
    }

    const finished = this.ghosts.filter((g) => this.time - g.startedAt >= g.duration);
    if (finished.length > 0) {
      this.ghosts = this.ghosts.filter((g) => this.time - g.startedAt < g.duration);
      for (const ghost of finished) {
        if (ghost.mode === "merge" && ghost.into !== null) this.land(ghost.into);
      }
    }

    this.breathing = this.reducedMotion ? new Set() : new Set(pickBreathing(this.order, this.time));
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
    if (this.stepOwed && this.bodies.length > 0) return true;
    if (this.ghosts.length > 0 || this.particles.length > 0 || this.echoes.length > 0) return true;
    if (this.breathing.size > 0) return true;
    if (kineticEnergy(this.bodies) > REST_ENERGY) return true;
    if (
      this.order.some(
        (n) =>
          n.held !== null ||
          !springAtRest(n.scale) ||
          n.radius !== n.r ||
          n.opacity < 1 ||
          n.bloomAt >= 0 ||
          n.emphasis !== this.nodeEmphasis(n.id) ||
          n.lift !== (this.isLifted(n.id) ? 1 : 0),
      )
    ) {
      return true;
    }
    return this.edges.some((e) => e.bornAt >= 0 || e.opacity < 1 || e.emphasis !== this.edgeEmphasis(e));
  }

  /** The topmost node under a world point, with a small tolerance. */
  pick(x: number, y: number, tolerance = 6): SceneNode | null {
    let best: SceneNode | null = null;
    let bestDist = Infinity;
    for (const node of this.order) {
      if (node.held) continue;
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

  /** How far the trace of an edge has got, from 0 to 1. */
  traceProgress(edge: SceneEdge): number {
    if (edge.bornAt < 0) return 1;
    return Math.min(1, Math.max(0, (this.time - edge.bornAt) / TRACE_MS));
  }

  // ----- highlight ----------------------------------------------------------

  private refreshHighlight(): void {
    const { hoverId, selectedId } = this.highlight;
    const active = hoverId !== null && this.nodes.has(hoverId) ? hoverId : selectedId;
    this.activeId = active !== null && this.nodes.has(active) ? active : null;
    const related = new Set<number>();
    if (this.activeId !== null) {
      for (const edge of this.edges) {
        if (edge.a.id === this.activeId) related.add(edge.b.id);
        else if (edge.b.id === this.activeId) related.add(edge.a.id);
      }
    }
    this.related = related;
  }

  private isLifted(id: number): boolean {
    return id === this.highlight.hoverId || id === this.highlight.selectedId;
  }

  /** Target emphasis of a node: full inside the highlighted subgraph. */
  private nodeEmphasis(id: number): number {
    const { searchHits, selectedId } = this.highlight;
    if (searchHits && !searchHits.has(id)) return DIMMED;
    if (this.activeId === null) return 1;
    return id === this.activeId || id === selectedId || this.related.has(id) ? 1 : DIMMED;
  }

  private edgeEmphasis(edge: SceneEdge): number {
    const ends = Math.min(this.nodeEmphasis(edge.a.id), this.nodeEmphasis(edge.b.id));
    if (this.activeId === null) return ends;
    return edge.a.id === this.activeId || edge.b.id === this.activeId ? ends : DIMMED;
  }

  // ----- internals ----------------------------------------------------------

  private syncEdges(edges: Record<string, GraphEdge>, arrived: ReadonlySet<number>): void {
    const next = new Map<string, SceneEdge>();
    for (const edge of Object.values(edges)) {
      const from = this.nodes.get(edge.from);
      const to = this.nodes.get(edge.to);
      if (!from || !to) continue;
      const key = edgeKey(edge.from, edge.to);
      const existing = this.edgeMap.get(key);
      if (existing) {
        // A stronger link was just confirmed again: send one light along it.
        if (edge.weight > existing.weight + 1e-6) this.emit(existing, existing.a.id !== edge.from);
        existing.kind = edge.kind;
        existing.weight = edge.weight;
        next.set(key, existing);
        continue;
      }
      // Draw from the node that was already there towards the newcomer.
      const reversed = arrived.has(from.id) && !arrived.has(to.id);
      const a = reversed ? to : from;
      const b = reversed ? from : to;
      const waiting = Math.max(a.held?.at ?? 0, b.held?.at ?? 0);
      next.set(key, {
        key,
        a,
        b,
        kind: edge.kind,
        weight: edge.weight,
        bornAt: this.reducedMotion ? -1 : Math.max(this.time, waiting),
        opacity: this.reducedMotion ? 0 : 1,
        emphasis: 1,
      });
    }
    this.edgeMap = next;
    this.edges = [...next.values()];
    this.particles = this.particles.filter((p) => next.get(p.edge.key) === p.edge);
  }

  private emit(edge: SceneEdge, reverse: boolean): void {
    if (this.reducedMotion || this.particles.length >= MAX_PARTICLES) return;
    // One light per edge at a time.
    if (this.particles.some((p) => p.edge === edge)) return;
    this.particles.push({ edge, startedAt: this.time, reverse });
  }

  private rebuildPhysics(): void {
    this.bodies = this.order.filter((n) => n.held === null);
    const index = new Map<number, number>();
    this.bodies.forEach((n, i) => index.set(n.id, i));
    this.links = [];
    for (const edge of this.edges) {
      const source = index.get(edge.a.id);
      const target = index.get(edge.b.id);
      if (source === undefined || target === undefined) continue;
      this.links.push({ source, target, weight: edge.weight });
    }
  }

  /** Let split children go when their turn has come. */
  private releaseHeld(): void {
    let released = false;
    for (const node of this.order) {
      const held = node.held;
      if (!held || this.time < held.at) continue;
      const kick = SPLIT_KICK / 60;
      node.x = held.parent.x + Math.cos(held.angle) * 4;
      node.y = held.parent.y + Math.sin(held.angle) * 4;
      node.vx = Math.cos(held.angle) * kick;
      node.vy = Math.sin(held.angle) * kick;
      node.bloomAt = this.time;
      node.touchedAt = this.time;
      node.held = null;
      released = true;
    }
    if (released) this.rebuildPhysics();
  }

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
    if (node.held) return;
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
    // The survivor of a merge leans towards the node it absorbs.
    const survivor = mode === "merge" && into !== null ? this.nodes.get(into) : undefined;
    if (survivor && !survivor.pinned && !this.reducedMotion) {
      const dx = node.x - survivor.x;
      const dy = node.y - survivor.y;
      const distance = Math.hypot(dx, dy);
      if (distance > 1e-6) {
        survivor.vx += (dx / distance) * (MERGE_PULL / 60);
        survivor.vy += (dy / distance) * (MERGE_PULL / 60);
      }
    }
  }

  /** A merge has arrived at its survivor. */
  private land(id: number): void {
    const node = this.nodes.get(id);
    if (!node || this.reducedMotion) return;
    this.impulse(id, MERGE_IMPULSE, PULSE_SPRING);
    this.echoes.push({ node: id, kind: node.kind, startedAt: this.time });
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
      scale: this.reducedMotion ? makeSpring(1) : makeSpring(SPAWN_FROM, 1),
      scaleConfig: SPAWN_SPRING,
      // Both modes fade in; with full motion the spring and bloom play on top.
      opacity: 0,
      bloomAt: -1,
      touchedAt: -1,
      emphasis: 1,
      lift: 0,
      held: null,
    };
  }

  private createNode(node: GraphNode, edges: Record<string, GraphEdge>, spawned: boolean): SceneNode {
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
    if (spawned) {
      created.touchedAt = this.time;
      if (!this.reducedMotion) created.bloomAt = this.time;
    }
    return created;
  }

  private createSplitChild(node: GraphNode, parent: SceneNode, index: number): SceneNode {
    // Children leave the parent in different directions, away from the centre.
    const outward = Math.atan2(parent.y, parent.x);
    const angle = outward + (index % 2 === 0 ? 1 : -1) * (0.5 + 0.45 * Math.floor(index / 2));
    const child = this.base(node, parent.x, parent.y);
    if (this.reducedMotion) {
      child.x += Math.cos(angle) * 4;
      child.y += Math.sin(angle) * 4;
      child.touchedAt = this.time;
    } else {
      child.held = { parent, at: this.time + staggerDelay(index), angle };
    }
    return child;
  }
}
