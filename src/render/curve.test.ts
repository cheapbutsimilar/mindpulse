import { describe, expect, it } from "vitest";
import { BEND_MAX, BEND_MIN, RIM_GAP, bendFor, edgeCurve, headOf, pointAt, sagitta } from "./curve";

const a = { id: 1, x: 0, y: 0, r: 15 };
const b = { id: 2, x: 200, y: 0, r: 20 };

describe("edgeCurve", () => {
  it("starts and ends just outside the two discs", () => {
    const curve = edgeCurve(a, b)!;
    expect(Math.hypot(curve.x0 - a.x, curve.y0 - a.y)).toBeCloseTo(a.r + RIM_GAP);
    expect(Math.hypot(curve.x1 - b.x, curve.y1 - b.y)).toBeCloseTo(b.r + RIM_GAP);
  });

  it("bends away from the straight line by the documented amount", () => {
    const curve = edgeCurve(a, b)!;
    expect(Math.abs(curve.cy)).toBeCloseTo(bendFor(200));
    expect(curve.cx).toBeCloseTo(100);
    expect(bendFor(10)).toBe(BEND_MIN);
    expect(bendFor(200)).toBeCloseTo(28);
    expect(bendFor(5000)).toBe(BEND_MAX);
  });

  it("is the same curve from either end", () => {
    const forward = edgeCurve(a, b)!;
    const backward = edgeCurve(b, a)!;
    expect(backward.cx).toBeCloseTo(forward.cx);
    expect(backward.cy).toBeCloseTo(forward.cy);
    expect(backward.x0).toBeCloseTo(forward.x1);
    expect(backward.y0).toBeCloseTo(forward.y1);
  });

  it("alternates the bend side with the parity of the ids", () => {
    const odd = edgeCurve(a, b)!;
    const even = edgeCurve(a, { ...b, id: 3 })!;
    expect(Math.sign(odd.cy)).toBe(-Math.sign(even.cy));
  });

  it("gives up when the discs touch", () => {
    expect(edgeCurve(a, { id: 2, x: 30, y: 0, r: 20 })).toBeNull();
    expect(edgeCurve(a, { ...a, id: 2 })).toBeNull();
  });
});

describe("points on a curve", () => {
  const curve = edgeCurve(a, b)!;

  it("runs from the start to the end", () => {
    expect(pointAt(curve, 0)).toEqual({ x: curve.x0, y: curve.y0 });
    const end = pointAt(curve, 1);
    expect(end.x).toBeCloseTo(curve.x1);
    expect(end.y).toBeCloseTo(curve.y1);
  });

  it("headOf traces the same path, only shorter", () => {
    const head = headOf(curve, 0.4);
    for (const t of [0, 0.25, 0.5, 1]) {
      const onHead = pointAt(head, t);
      const onWhole = pointAt(curve, t * 0.4);
      expect(onHead.x).toBeCloseTo(onWhole.x);
      expect(onHead.y).toBeCloseTo(onWhole.y);
    }
    expect(headOf(curve, 2)).toEqual(headOf(curve, 1));
  });

  it("stays within half the bend of its chord", () => {
    expect(sagitta(curve)).toBeLessThanOrEqual(BEND_MAX / 2 + 1);
    expect(sagitta(curve)).toBeGreaterThan(BEND_MIN / 2 - 1);
  });
});
