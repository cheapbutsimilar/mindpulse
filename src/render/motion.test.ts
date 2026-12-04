import { describe, expect, it } from "vitest";
import {
  BLOOM_FROM,
  BLOOM_MS,
  BLOOM_TO,
  BREATH_HIGH,
  BREATH_LOW,
  BREATH_MAX,
  BREATH_MS,
  BREATH_WINDOW_MS,
  PULSE_SPRING,
  SPAWN_FROM,
  SPAWN_SPRING,
  SPLIT_STAGGER_MS,
  bloomAt,
  breath,
  breathHalo,
  dampingRatio,
  easeInOut,
  easeOut,
  pickBreathing,
  staggerDelay,
  toward,
  makeSpring,
  radiusForWeight,
  springAtRest,
  stepSpring,
} from "./motion";

describe("springs", () => {
  it("spawn spring overshoots by roughly a fifth and then settles at 1", () => {
    const spring = makeSpring(0, 1);
    let peak = 0;
    for (let i = 0; i < 180; i++) {
      stepSpring(spring, SPAWN_SPRING, 1 / 60);
      peak = Math.max(peak, spring.value);
    }
    expect(dampingRatio(SPAWN_SPRING)).toBeCloseTo(0.47, 2);
    expect(peak).toBeGreaterThan(1.12);
    expect(peak).toBeLessThan(1.26);
    expect(springAtRest(spring)).toBe(true);
    expect(spring.value).toBeCloseTo(1, 3);
  });

  it("a node spawning from 0.6 overshoots 1 by a few percent", () => {
    const spring = makeSpring(SPAWN_FROM, 1);
    let peak = 0;
    for (let i = 0; i < 180; i++) {
      stepSpring(spring, SPAWN_SPRING, 1 / 60);
      peak = Math.max(peak, spring.value);
    }
    expect(peak).toBeGreaterThan(1.05);
    expect(peak).toBeLessThan(1.11);
    expect(spring.value).toBeCloseTo(1, 3);
  });

  it("gives the same result for one large step and many small ones", () => {
    const a = makeSpring(0, 1);
    const b = makeSpring(0, 1);
    stepSpring(a, SPAWN_SPRING, 1 / 30);
    stepSpring(b, SPAWN_SPRING, 1 / 120);
    stepSpring(b, SPAWN_SPRING, 1 / 120);
    stepSpring(b, SPAWN_SPRING, 1 / 120);
    stepSpring(b, SPAWN_SPRING, 1 / 120);
    expect(a.value).toBeCloseTo(b.value, 9);
  });

  it("returns to rest after an impulse", () => {
    const spring = makeSpring(1, 1);
    spring.value += 0.1;
    for (let i = 0; i < 120; i++) stepSpring(spring, PULSE_SPRING, 1 / 60);
    expect(springAtRest(spring)).toBe(true);
  });
});

describe("helpers", () => {
  it("easeOut is monotonic from 0 to 1 and clamps", () => {
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(-1)).toBe(0);
    expect(easeOut(2)).toBe(1);
    expect(easeOut(0.5)).toBeGreaterThan(0.5);
  });

  it("maps weight to radius with a cap", () => {
    expect(radiusForWeight(1)).toBe(15);
    expect(radiusForWeight(4)).toBe(20);
    expect(radiusForWeight(1000)).toBe(34);
    expect(radiusForWeight(-1)).toBe(10);
  });
});

describe("second-pass motion", () => {
  it("easeInOut is symmetric and clamps", () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(0.25) + easeInOut(0.75)).toBeCloseTo(1);
    expect(easeInOut(7)).toBe(1);
  });

  it("toward moves at a constant rate and lands exactly", () => {
    expect(toward(0, 1, 75, 150)).toBeCloseTo(0.5);
    expect(toward(1, 0.22, 75, 150)).toBeCloseTo(0.5);
    expect(toward(0.95, 1, 75, 150)).toBe(1);
    expect(toward(0.3, 1, 16, 0)).toBe(1);
  });

  it("breath is a smooth loop between the two halo strengths", () => {
    expect(breath(0)).toBeCloseTo(0);
    expect(breath(BREATH_MS / 2)).toBeCloseTo(1);
    expect(breath(BREATH_MS)).toBeCloseTo(0);
    expect(breathHalo(0)).toBeCloseTo(BREATH_LOW);
    expect(breathHalo(BREATH_MS / 2)).toBeCloseTo(BREATH_HIGH);
    for (let t = 0; t < BREATH_MS; t += 100) {
      expect(breathHalo(t)).toBeGreaterThanOrEqual(BREATH_LOW - 1e-9);
      expect(breathHalo(t)).toBeLessThanOrEqual(BREATH_HIGH + 1e-9);
    }
  });

  it("a bloom fades out while it spreads", () => {
    expect(bloomAt(0)).toEqual({ strength: 1, spread: BLOOM_FROM });
    const end = bloomAt(BLOOM_MS);
    expect(end.strength).toBeCloseTo(0);
    expect(end.spread).toBeCloseTo(BLOOM_TO);
    const mid = bloomAt(BLOOM_MS / 2);
    expect(mid.strength).toBeLessThan(0.5); // ease-out: most of it happens early
    expect(mid.spread).toBeGreaterThan((BLOOM_FROM + BLOOM_TO) / 2);
  });

  it("only the most recently mentioned nodes breathe, never more than two", () => {
    const nodes = [
      { id: 1, touchedAt: 1000 },
      { id: 2, touchedAt: 4000 },
      { id: 3, touchedAt: 3000 },
      { id: 4, touchedAt: -1 },
    ];
    expect(BREATH_MAX).toBe(2);
    expect(pickBreathing(nodes, 5000)).toEqual([2, 3]);
    // Node 1 has dropped out of the window, the others have not yet.
    expect(pickBreathing(nodes, 1000 + BREATH_WINDOW_MS)).toEqual([2, 3]);
    expect(pickBreathing(nodes, 3000 + BREATH_WINDOW_MS)).toEqual([2]);
    expect(pickBreathing(nodes, 4000 + BREATH_WINDOW_MS)).toEqual([]);
    expect(pickBreathing([], 0)).toEqual([]);
  });

  it("split children wake up one after another within the documented stagger", () => {
    expect(staggerDelay(0)).toBe(0);
    expect(staggerDelay(2)).toBe(2 * SPLIT_STAGGER_MS);
    expect(SPLIT_STAGGER_MS).toBeGreaterThanOrEqual(40);
    expect(SPLIT_STAGGER_MS).toBeLessThanOrEqual(80);
  });
});
