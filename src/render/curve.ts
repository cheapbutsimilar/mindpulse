// Edge geometry: a quadratic Bézier between the rims of two nodes.
// Pure functions, tested in curve.test.ts. See DESIGN.md §7.2.

export interface Curve {
  x0: number;
  y0: number;
  /** Control point. */
  cx: number;
  cy: number;
  x1: number;
  y1: number;
}

export interface CurveEnd {
  id: number;
  x: number;
  y: number;
  /** Radius to stay clear of. */
  r: number;
}

export const BEND_RATIO = 0.14;
export const BEND_MIN = 8;
export const BEND_MAX = 30;
/** Space between a node's rim and the end of its edges. */
export const RIM_GAP = 2;

/** How far the control point leaves the straight line, for a given length. */
export function bendFor(distance: number): number {
  return Math.min(BEND_MAX, Math.max(BEND_MIN, distance * BEND_RATIO));
}

/**
 * The curve from the rim of `from` to the rim of `to`, or `null` when the two
 * discs touch. The bend side depends only on the two ids, so the same edge
 * bends the same way whichever end it is drawn from.
 */
export function edgeCurve(from: CurveEnd, to: CurveEnd): Curve | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= from.r + to.r + RIM_GAP * 2) return null;

  // Perpendicular of the direction from the lower id to the higher id.
  const flip = from.id <= to.id ? 1 : -1;
  const nx = (-dy / distance) * flip;
  const ny = (dx / distance) * flip;
  const side = (from.id + to.id) % 2 === 0 ? 1 : -1;
  const bend = bendFor(distance) * side;
  const cx = (from.x + to.x) / 2 + nx * bend;
  const cy = (from.y + to.y) / 2 + ny * bend;

  // Leave each disc in the direction of the control point.
  const a = Math.hypot(cx - from.x, cy - from.y);
  const b = Math.hypot(cx - to.x, cy - to.y);
  const ra = from.r + RIM_GAP;
  const rb = to.r + RIM_GAP;
  return {
    x0: from.x + ((cx - from.x) / a) * ra,
    y0: from.y + ((cy - from.y) / a) * ra,
    cx,
    cy,
    x1: to.x + ((cx - to.x) / b) * rb,
    y1: to.y + ((cy - to.y) / b) * rb,
  };
}

export function pointAt(curve: Curve, t: number): { x: number; y: number } {
  const u = 1 - t;
  return {
    x: u * u * curve.x0 + 2 * u * t * curve.cx + t * t * curve.x1,
    y: u * u * curve.y0 + 2 * u * t * curve.cy + t * t * curve.y1,
  };
}

/** The part of the curve from its start to `t` (de Casteljau). */
export function headOf(curve: Curve, t: number): Curve {
  const c = Math.min(1, Math.max(0, t));
  const end = pointAt(curve, c);
  return {
    x0: curve.x0,
    y0: curve.y0,
    cx: curve.x0 + (curve.cx - curve.x0) * c,
    cy: curve.y0 + (curve.cy - curve.y0) * c,
    x1: end.x,
    y1: end.y,
  };
}

/** Largest distance between the curve and its chord: half the bend. */
export function sagitta(curve: Curve): number {
  const mid = pointAt(curve, 0.5);
  return Math.hypot(mid.x - (curve.x0 + curve.x1) / 2, mid.y - (curve.y0 + curve.y1) / 2);
}
