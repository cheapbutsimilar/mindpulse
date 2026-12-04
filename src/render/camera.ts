// Pan and zoom maths. Pure functions, tested in camera.test.ts.

export interface Camera {
  /** World point shown at the centre of the viewport. */
  x: number;
  y: number;
  /** Zoom factor: screen pixels per world pixel. */
  k: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 3;

export function clampZoom(k: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

export function worldToScreen(p: Point, camera: Camera, viewport: Viewport): Point {
  return {
    x: (p.x - camera.x) * camera.k + viewport.width / 2,
    y: (p.y - camera.y) * camera.k + viewport.height / 2,
  };
}

export function screenToWorld(p: Point, camera: Camera, viewport: Viewport): Point {
  return {
    x: (p.x - viewport.width / 2) / camera.k + camera.x,
    y: (p.y - viewport.height / 2) / camera.k + camera.y,
  };
}

/** Zoom by `factor` while keeping the world point under `screen` fixed. */
export function zoomAt(camera: Camera, screen: Point, factor: number, viewport: Viewport): Camera {
  const k = clampZoom(camera.k * factor);
  const anchor = screenToWorld(screen, camera, viewport);
  return {
    k,
    x: anchor.x - (screen.x - viewport.width / 2) / k,
    y: anchor.y - (screen.y - viewport.height / 2) / k,
  };
}

/** Move the camera by a drag of `dx, dy` screen pixels. */
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  return { ...camera, x: camera.x - dx / camera.k, y: camera.y - dy / camera.k };
}

/** A camera that shows every point with `padding` screen pixels around them. */
export function fitTo(points: readonly (Point & { r?: number })[], viewport: Viewport, padding = 64): Camera {
  if (points.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
    return { x: 0, y: 0, k: 1 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    const r = p.r ?? 0;
    minX = Math.min(minX, p.x - r);
    minY = Math.min(minY, p.y - r);
    maxX = Math.max(maxX, p.x + r);
    maxY = Math.max(maxY, p.y + r);
  }
  const w = Math.max(maxX - minX, 1);
  const h = Math.max(maxY - minY, 1);
  const k = clampZoom(
    Math.min(
      Math.max(viewport.width - padding * 2, 1) / w,
      Math.max(viewport.height - padding * 2, 1) / h,
      1.25,
    ),
  );
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, k };
}

/**
 * The nearest point in a direction, for arrow-key navigation.
 * Candidates outside a 120° cone around the direction are ignored.
 */
export function nearestInDirection<T extends Point>(
  from: Point,
  candidates: readonly T[],
  direction: Point,
): T | null {
  let best: T | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const dx = c.x - from.x;
    const dy = c.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) continue;
    const cos = (dx * direction.x + dy * direction.y) / dist;
    if (cos < 0.5) continue;
    // Prefer close points that are well aligned with the direction.
    const score = dist * (2 - cos);
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

// ----- insets: keeping the graph clear of the floating panels (DESIGN.md §6.3) -----

/** Screen space covered by floating chrome on each side of the viewport. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Smallest free area worth fitting into. Below it the insets are ignored. */
export const MIN_FREE = 160;

/** Offset of the free area's centre from the viewport's centre, in screen pixels. */
export function freeCentreOffset(insets: Insets): Point {
  return { x: (insets.left - insets.right) / 2, y: (insets.top - insets.bottom) / 2 };
}

/**
 * Like {@link fitTo}, but the points are fitted into the part of the viewport
 * that the insets leave free, and centred there.
 */
export function fitWithin(
  points: readonly (Point & { r?: number })[],
  viewport: Viewport,
  insets: Insets,
  padding = 48,
): Camera {
  const freeW = viewport.width - insets.left - insets.right;
  const freeH = viewport.height - insets.top - insets.bottom;
  const used: Insets = {
    left: freeW >= MIN_FREE ? insets.left : 0,
    right: freeW >= MIN_FREE ? insets.right : 0,
    top: freeH >= MIN_FREE ? insets.top : 0,
    bottom: freeH >= MIN_FREE ? insets.bottom : 0,
  };
  const free = {
    width: viewport.width - used.left - used.right,
    height: viewport.height - used.top - used.bottom,
  };
  const camera = fitTo(points, free, padding);
  const offset = freeCentreOffset(used);
  return { k: camera.k, x: camera.x - offset.x / camera.k, y: camera.y - offset.y / camera.k };
}

/**
 * The camera after the insets change, when the user has taken over the view:
 * same zoom, shifted so that what was at the centre of the old free area is
 * at the centre of the new one.
 */
export function reframe(camera: Camera, previous: Insets, next: Insets): Camera {
  const from = freeCentreOffset(previous);
  const to = freeCentreOffset(next);
  return {
    k: camera.k,
    x: camera.x - (to.x - from.x) / camera.k,
    y: camera.y - (to.y - from.y) / camera.k,
  };
}

/**
 * Move `current` towards `target` with exponential decay: after `halfLifeMs`
 * half of the distance is left, whatever the frame rate.
 */
export function approach(current: Camera, target: Camera, dtMs: number, halfLifeMs = 140): Camera {
  if (halfLifeMs <= 0) return target;
  const keep = Math.pow(0.5, Math.max(dtMs, 0) / halfLifeMs);
  return {
    x: target.x + (current.x - target.x) * keep,
    y: target.y + (current.y - target.y) * keep,
    k: target.k + (current.k - target.k) * keep,
  };
}

/** True when two cameras differ by less than a third of a screen pixel. */
export function cameraSettled(a: Camera, b: Camera): boolean {
  return Math.abs(a.x - b.x) * b.k < 0.3 && Math.abs(a.y - b.y) * b.k < 0.3 && Math.abs(a.k - b.k) < 0.002;
}
