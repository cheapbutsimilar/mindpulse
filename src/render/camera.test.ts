import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  NO_INSETS,
  approach,
  cameraSettled,
  fitTo,
  fitWithin,
  freeCentreOffset,
  reframe,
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

describe("insets", () => {
  const points = [
    { x: -100, y: -50 },
    { x: 100, y: 50 },
  ];
  const big = { width: 1280, height: 800 };
  const insets = { top: 72, right: 344, bottom: 60, left: 364 };

  it("fitWithin without insets is fitTo", () => {
    expect(fitWithin(points, big, NO_INSETS, 64)).toEqual(fitTo(points, big, 64));
  });

  it("centres the content in the area the panels leave free", () => {
    const camera = fitWithin(points, big, insets, 40);
    const centre = worldToScreen({ x: 0, y: 0 }, camera, big);
    expect(centre.x).toBeCloseTo(insets.left + (big.width - insets.left - insets.right) / 2);
    expect(centre.y).toBeCloseTo(insets.top + (big.height - insets.top - insets.bottom) / 2);
  });

  it("keeps every point inside the free area", () => {
    const camera = fitWithin(points, big, insets, 40);
    for (const p of points) {
      const s = worldToScreen(p, camera, big);
      expect(s.x).toBeGreaterThanOrEqual(insets.left + 39);
      expect(s.x).toBeLessThanOrEqual(big.width - insets.right - 39);
      expect(s.y).toBeGreaterThanOrEqual(insets.top + 39);
      expect(s.y).toBeLessThanOrEqual(big.height - insets.bottom - 39);
    }
  });

  it("ignores insets that leave no usable room", () => {
    const phone = { width: 390, height: 700 };
    const covered = { top: 0, right: 200, bottom: 0, left: 200 };
    expect(fitWithin(points, phone, covered, 32)).toEqual(fitTo(points, phone, 32));
  });

  it("reframe moves the view by the shift of the free centre and keeps the zoom", () => {
    const camera = { x: 10, y: 20, k: 2 };
    const open = { top: 0, right: 344, bottom: 0, left: 0 };
    const moved = reframe(camera, NO_INSETS, open);
    expect(moved.k).toBe(2);
    // The free centre moved 172px left, so the content follows it.
    const before = worldToScreen({ x: 10, y: 20 }, camera, big);
    const after = worldToScreen({ x: 10, y: 20 }, moved, big);
    expect(after.x - before.x).toBeCloseTo(freeCentreOffset(open).x);
    expect(after.x - before.x).toBeCloseTo(-172);
    expect(after.y).toBeCloseTo(before.y);
    // Closing the panel undoes it.
    const back = reframe(moved, open, NO_INSETS);
    expect(back.x).toBeCloseTo(camera.x);
    expect(back.y).toBeCloseTo(camera.y);
  });
});

describe("approach", () => {
  const from = { x: 0, y: 0, k: 1 };
  const to = { x: 100, y: -40, k: 2 };

  it("halves the distance every half-life", () => {
    const once = approach(from, to, 140, 140);
    expect(once.x).toBeCloseTo(50);
    expect(once.y).toBeCloseTo(-20);
    expect(once.k).toBeCloseTo(1.5);
  });

  it("does not depend on how the time is split into frames", () => {
    let camera = from;
    for (let i = 0; i < 28; i++) camera = approach(camera, to, 10, 140);
    const whole = approach(from, to, 280, 140);
    expect(camera.x).toBeCloseTo(whole.x);
    expect(camera.k).toBeCloseTo(whole.k);
  });

  it("never overshoots, and jumps when the half-life is zero", () => {
    let camera = from;
    for (let i = 0; i < 400; i++) {
      camera = approach(camera, to, 16);
      expect(camera.x).toBeLessThanOrEqual(100);
      expect(camera.k).toBeLessThanOrEqual(2);
    }
    expect(cameraSettled(camera, to)).toBe(true);
    expect(cameraSettled(from, to)).toBe(false);
    expect(approach(from, to, 16, 0)).toEqual(to);
  });
});
