import { describe, expect, it } from "vitest";
import {
  PULSE_SPRING,
  SPAWN_SPRING,
  dampingRatio,
  easeOut,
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
