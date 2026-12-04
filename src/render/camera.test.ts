import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  fitTo,
  nearestInDirection,
  panBy,
  screenToWorld,
  worldToScreen,
  zoomAt,
} from "./camera";

const viewport = { width: 800, height: 600 };

describe("camera", () => {
  it("round-trips between world and screen", () => {
    const camera = { x: 40, y: -25, k: 1.7 };
    const p = { x: 123, y: -456 };
    const back = screenToWorld(worldToScreen(p, camera, viewport), camera, viewport);
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  });

  it("puts the camera position at the viewport centre", () => {
    expect(worldToScreen({ x: 10, y: 20 }, { x: 10, y: 20, k: 2 }, viewport)).toEqual({ x: 400, y: 300 });
  });

  it("zooms around the cursor", () => {
    const camera = { x: 0, y: 0, k: 1 };
    const cursor = { x: 600, y: 150 };
    const before = screenToWorld(cursor, camera, viewport);
    const zoomed = zoomAt(camera, cursor, 1.5, viewport);
    const after = screenToWorld(cursor, zoomed, viewport);
    expect(zoomed.k).toBeCloseTo(1.5, 9);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it("clamps zoom", () => {
    const camera = { x: 0, y: 0, k: 1 };
    expect(zoomAt(camera, { x: 0, y: 0 }, 100, viewport).k).toBe(MAX_ZOOM);
    expect(zoomAt(camera, { x: 0, y: 0 }, 0.001, viewport).k).toBe(MIN_ZOOM);
  });

  it("pans by screen pixels scaled by zoom", () => {
    expect(panBy({ x: 0, y: 0, k: 2 }, 100, -50)).toEqual({ x: -50, y: 25, k: 2 });
  });

  it("fits all points inside the padded viewport", () => {
    const points = [
      { x: -500, y: -100, r: 20 },
      { x: 700, y: 300, r: 20 },
    ];
    const camera = fitTo(points, viewport, 64);
    for (const p of points) {
      const s = worldToScreen(p, camera, viewport);
      expect(s.x).toBeGreaterThanOrEqual(64 - 1e-6);
      expect(s.x).toBeLessThanOrEqual(viewport.width - 64 + 1e-6);
      expect(s.y).toBeGreaterThanOrEqual(64 - 1e-6);
      expect(s.y).toBeLessThanOrEqual(viewport.height - 64 + 1e-6);
    }
    expect(fitTo([], viewport)).toEqual({ x: 0, y: 0, k: 1 });
  });

  it("does not zoom in past 1.25 for a small graph", () => {
    expect(fitTo([{ x: 0, y: 0 }, { x: 10, y: 0 }], viewport).k).toBe(1.25);
  });

  it("finds the nearest point in a direction", () => {
    const from = { x: 0, y: 0 };
    const right = { x: 100, y: 10, id: "right" };
    const farRight = { x: 300, y: 0, id: "far" };
    const up = { x: 0, y: -80, id: "up" };
    const all = [right, farRight, up];
    expect(nearestInDirection(from, all, { x: 1, y: 0 })?.id).toBe("right");
    expect(nearestInDirection(from, all, { x: 0, y: -1 })?.id).toBe("up");
    expect(nearestInDirection(from, all, { x: -1, y: 0 })).toBeNull();
  });
});
