// Motion constants and spring maths for the graph canvas. See DESIGN.md §6.2.

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

export const SPAWN_SPRING: SpringConfig = { stiffness: 220, damping: 14, mass: 1 };
export const PARENT_SPRING: SpringConfig = { stiffness: 180, damping: 12, mass: 1 };
export const PULSE_SPRING: SpringConfig = { stiffness: 260, damping: 16, mass: 1 };

/** Scale a node starts from when it spawns. */
export const SPAWN_FROM = 0.6;
export const BLOOM_MS = 900;
/** Bloom radius as a multiple of the node radius, at the start and the end. */
export const BLOOM_FROM = 1.6;
export const BLOOM_TO = 3.2;
export const MERGE_MS = 420;
/** How fast the survivor of a merge is pulled towards the absorbed node, px/s. */
export const MERGE_PULL = 80;
export const ECHO_MS = 600;
export const ECHO_SPREAD = 22;
export const PRUNE_MS = 500;
export const TRACE_MS = 420;
export const PARTICLE_MS = 700;
export const MAX_PARTICLES = 8;
export const SPLIT_KICK = 220;
export const SPLIT_STAGGER_MS = 60;
export const PARENT_PUNCH = 0.16;
export const PULSE_IMPULSE = 0.1;
export const MERGE_IMPULSE = 0.18;
export const REDUCED_FADE_MS = 120;

export const BREATH_MS = 2400;
/** A node breathes for this long after it was last mentioned. */
export const BREATH_WINDOW_MS = 6000;
/** At most this many nodes breathe at once. */
export const BREATH_MAX = 2;
/** Halo strength of a breathing node, as a share of the bloom opacity. */
export const BREATH_LOW = 0.38;
export const BREATH_HIGH = 0.95;
/** Halo strength of a hovered or selected node. */
export const LIFT_HALO = 0.8;

export const EMPHASIS_MS = 150;
/** Opacity of everything outside the highlighted subgraph. */
export const DIMMED = 0.22;
export const LABEL_FADE_MS = 120;
/** A label that lost its place waits this long before it may come back, so crowded labels do not flicker. */
export const LABEL_REST_MS = 600;
export const CAMERA_HALF_LIFE_MS = 140;

export interface Spring {
  value: number;
  velocity: number;
  target: number;
}

export function makeSpring(value: number, target = value): Spring {
  return { value, velocity: 0, target };
}

/** Advance a damped spring by `dt` seconds (semi-implicit Euler, sub-stepped). */
export function stepSpring(spring: Spring, config: SpringConfig, dt: number): void {
  const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const force = -config.stiffness * (spring.value - spring.target) - config.damping * spring.velocity;
    spring.velocity += (force / config.mass) * h;
    spring.value += spring.velocity * h;
  }
}

export function springAtRest(spring: Spring, epsilon = 0.001): boolean {
  return Math.abs(spring.value - spring.target) < epsilon && Math.abs(spring.velocity) < epsilon;
}

/** Damping ratio ζ. Below 1 the spring overshoots. */
export function dampingRatio(config: SpringConfig): number {
  return config.damping / (2 * Math.sqrt(config.stiffness * config.mass));
}

/** The UI curve `cubic-bezier(.2, .8, .2, 1)`, approximated for canvas use. */
export function easeOut(t: number): number {
  const c = Math.min(Math.max(t, 0), 1);
  return 1 - Math.pow(1 - c, 3);
}

/** Node radius from weight: `10 + 5·√weight`, capped at 34. */
export function radiusForWeight(weight: number): number {
  return Math.min(34, 10 + 5 * Math.sqrt(Math.max(weight, 0)));
}

export function easeInOut(t: number): number {
  const c = Math.min(Math.max(t, 0), 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/** Move `value` towards `target` at a constant rate that covers 0→1 in `durationMs`. */
export function toward(value: number, target: number, dtMs: number, durationMs: number): number {
  if (durationMs <= 0) return target;
  const step = dtMs / durationMs;
  if (Math.abs(target - value) <= step) return target;
  return value + Math.sign(target - value) * step;
}

/** Breathing curve: 0 at the start of each period, 1 in the middle, smooth. */
export function breath(timeMs: number, periodMs = BREATH_MS): number {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * timeMs) / periodMs);
}

/** Halo strength of a breathing node at `timeMs`. */
export function breathHalo(timeMs: number): number {
  return BREATH_LOW + (BREATH_HIGH - BREATH_LOW) * breath(timeMs);
}

/** Strength and radius factor of a spawn bloom `elapsedMs` after it started. */
export function bloomAt(elapsedMs: number): { strength: number; spread: number } {
  const e = easeOut(elapsedMs / BLOOM_MS);
  return { strength: 1 - e, spread: BLOOM_FROM + (BLOOM_TO - BLOOM_FROM) * e };
}

/**
 * The nodes that breathe at `now`: the most recently touched ones inside the
 * window, never more than {@link BREATH_MAX}.
 */
export function pickBreathing(nodes: Iterable<{ id: number; touchedAt: number }>, now: number): number[] {
  const recent: { id: number; touchedAt: number }[] = [];
  for (const node of nodes) {
    if (node.touchedAt >= 0 && now - node.touchedAt < BREATH_WINDOW_MS) recent.push(node);
  }
  recent.sort((a, b) => b.touchedAt - a.touchedAt || a.id - b.id);
  return recent.slice(0, BREATH_MAX).map((n) => n.id);
}

/** When split child number `index` wakes up, relative to the split. */
export function staggerDelay(index: number): number {
  return index * SPLIT_STAGGER_MS;
}
