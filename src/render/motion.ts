// Motion constants and spring maths for the graph canvas. See DESIGN.md §6.2.

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

export const SPAWN_SPRING: SpringConfig = { stiffness: 220, damping: 14, mass: 1 };
export const PARENT_SPRING: SpringConfig = { stiffness: 180, damping: 12, mass: 1 };
export const PULSE_SPRING: SpringConfig = { stiffness: 260, damping: 16, mass: 1 };

export const GLOW_MS = 900;
export const GLOW_SPREAD = 18;
export const MERGE_MS = 420;
export const PRUNE_MS = 500;
export const SPLIT_LINE_MS = 420;
export const SPLIT_KICK = 220;
export const PULSE_IMPULSE = 0.1;
export const MERGE_IMPULSE = 0.18;
export const PARENT_DIP = 0.14;
export const REDUCED_FADE_MS = 120;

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
