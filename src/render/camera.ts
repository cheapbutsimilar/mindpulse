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
