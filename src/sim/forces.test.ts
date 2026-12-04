import { describe, expect, it } from "vitest";
import {
  type Body,
  DEFAULT_PARAMS,
  REDUCED_MOTION_PARAMS,
  buildQuadtree,
  clusterCentroids,
  kineticEnergy,
  repulsionBruteForce,
  repulsionOn,
  resolveCollisions,
  springForce,
  step,
} from "./forces";

function body(x: number, y: number, extra: Partial<Body> = {}): Body {
  return { x, y, vx: 0, vy: 0, r: 12, cluster: 0, pinned: false, ...extra };
}

/** Deterministic pseudo-random points. */
function cloud(n: number, spread: number): Body[] {
  let seed = 12345;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  return Array.from({ length: n }, (_, i) => body((next() - 0.5) * spread, (next() - 0.5) * spread, { cluster: i % 4 }));
}

describe("quadtree", () => {
  it("counts every body and keeps the centre of mass", () => {
    const bodies = cloud(50, 800);
    const tree = buildQuadtree(bodies)!;
    expect(tree.mass).toBe(50);
    const cx = bodies.reduce((s, b) => s + b.x, 0) / 50;
    const cy = bodies.reduce((s, b) => s + b.y, 0) / 50;
    expect(tree.mx).toBeCloseTo(cx, 6);
    expect(tree.my).toBeCloseTo(cy, 6);
  });

  it("returns null for no bodies and survives coincident points", () => {
    expect(buildQuadtree([])).toBeNull();
    const same = [body(5, 5), body(5, 5), body(5, 5)];
    const tree = buildQuadtree(same)!;
    expect(tree.mass).toBe(3);
    const [fx, fy] = repulsionOn(tree, same, 0, DEFAULT_PARAMS);
    expect(Number.isFinite(fx) && Number.isFinite(fy)).toBe(true);
    expect(Math.hypot(fx, fy)).toBeGreaterThan(0);
  });
});

describe("repulsion", () => {
  it("is exact with theta 0", () => {
    const bodies = cloud(40, 600);
    const tree = buildQuadtree(bodies)!;
    const exact = { ...DEFAULT_PARAMS, theta: 0 };
    for (let i = 0; i < bodies.length; i++) {
      const [ax, ay] = repulsionOn(tree, bodies, i, exact);
      const [bx, by] = repulsionBruteForce(bodies, i, exact);
      expect(ax).toBeCloseTo(bx, 6);
      expect(ay).toBeCloseTo(by, 6);
    }
  });

  it("stays close to brute force with the default theta", () => {
    const bodies = cloud(120, 1200);
    const tree = buildQuadtree(bodies)!;
    let error = 0;
    let total = 0;
    for (let i = 0; i < bodies.length; i++) {
      const [ax, ay] = repulsionOn(tree, bodies, i, DEFAULT_PARAMS);
      const [bx, by] = repulsionBruteForce(bodies, i, DEFAULT_PARAMS);
      error += Math.hypot(ax - bx, ay - by);
      total += Math.hypot(bx, by);
    }
    expect(error / total).toBeLessThan(0.1);
  });

  it("pushes two bodies apart along the line between them", () => {
    const bodies = [body(0, 0), body(100, 0)];
    const tree = buildQuadtree(bodies)!;
    const [fx0, fy0] = repulsionOn(tree, bodies, 0, DEFAULT_PARAMS);
    const [fx1] = repulsionOn(tree, bodies, 1, DEFAULT_PARAMS);
    expect(fx0).toBeCloseTo(-DEFAULT_PARAMS.repulsion / 10000, 9);
    expect(fy0).toBeCloseTo(0, 9);
    expect(fx1).toBeCloseTo(-fx0, 9);
  });
});

describe("springs", () => {
  it("pulls when stretched, pushes when compressed, rests at the natural length", () => {
    const a = body(0, 0);
    const rest = DEFAULT_PARAMS.springLength + 24;
    expect(springForce(a, body(rest + 50, 0), 1, DEFAULT_PARAMS)[0]).toBeGreaterThan(0);
    expect(springForce(a, body(rest - 50, 0), 1, DEFAULT_PARAMS)[0]).toBeLessThan(0);
    expect(springForce(a, body(rest, 0), 1, DEFAULT_PARAMS)[0]).toBeCloseTo(0, 9);
  });

  it("grows with weight up to the cap", () => {
    const a = body(0, 0);
    const b = body(300, 0);
    const f1 = springForce(a, b, 1, DEFAULT_PARAMS)[0];
    const f4 = springForce(a, b, 4, DEFAULT_PARAMS)[0];
    const f9 = springForce(a, b, 9, DEFAULT_PARAMS)[0];
    expect(f4).toBeCloseTo(f1 * 2, 9);
    expect(f9).toBeCloseTo(f4, 9);
  });
});

describe("clusters and collisions", () => {
  it("computes centroids per cluster", () => {
    const c = clusterCentroids([body(0, 0, { cluster: 1 }), body(10, 20, { cluster: 1 }), body(7, 7, { cluster: 2 })]);
    expect(c.get(1)).toEqual({ x: 5, y: 10, n: 2 });
    expect(c.get(2)).toEqual({ x: 7, y: 7, n: 1 });
  });

  it("separates overlapping bodies to the minimum distance", () => {
    const bodies = [body(0, 0), body(10, 0)];
    resolveCollisions(bodies, 10);
    expect(bodies[1]!.x - bodies[0]!.x).toBeCloseTo(34, 9);
    expect(bodies[0]!.x).toBeCloseTo(-12, 9);
  });

  it("moves only the free body when the other is pinned", () => {
    const bodies = [body(0, 0, { pinned: true }), body(10, 0)];
    resolveCollisions(bodies, 10);
    expect(bodies[0]!.x).toBe(0);
    expect(bodies[1]!.x).toBeCloseTo(34, 9);
  });
});

describe("step", () => {
  function settle(bodies: Body[], links: Parameters<typeof step>[1], steps: number, params = DEFAULT_PARAMS) {
    for (let i = 0; i < steps; i++) step(bodies, links, params);
  }

  it("does nothing for an empty graph", () => {
    expect(() => step([], [])).not.toThrow();
  });

  it("keeps pinned bodies in place", () => {
    const bodies = [body(0, 0, { pinned: true }), body(30, 0), body(-30, 10)];
    settle(bodies, [{ source: 0, target: 1, weight: 1 }], 200);
    expect(bodies[0]).toMatchObject({ x: 0, y: 0, vx: 0, vy: 0 });
  });

  it("comes to rest with linked bodies near the spring length", () => {
    const bodies = [body(-5, 0), body(5, 1)];
    settle(bodies, [{ source: 0, target: 1, weight: 1 }], 900);
    expect(kineticEnergy(bodies)).toBeLessThan(0.02);
    const dist = Math.hypot(bodies[1]!.x - bodies[0]!.x, bodies[1]!.y - bodies[0]!.y);
    // Repulsion pushes out, the spring and cluster pull hold the pair together.
    expect(dist).toBeGreaterThan(80);
    expect(dist).toBeLessThan(220);
  });

  it("never overlaps bodies after settling and stays finite", () => {
    const bodies = cloud(60, 200);
    const links = Array.from({ length: 59 }, (_, i) => ({ source: i, target: i + 1, weight: 1 + (i % 3) }));
    settle(bodies, links, 600);
    for (const b of bodies) {
      expect(Number.isFinite(b.x) && Number.isFinite(b.y)).toBe(true);
    }
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const d = Math.hypot(bodies[i]!.x - bodies[j]!.x, bodies[i]!.y - bodies[j]!.y);
        expect(d).toBeGreaterThan(bodies[i]!.r + bodies[j]!.r);
      }
    }
  });

  it("pulls members of a cluster closer than strangers", () => {
    // Each body starts next to a stranger and far from its cluster mate.
    const bodies = [
      body(-300, 0, { cluster: 1 }),
      body(300, 0, { cluster: 1 }),
      body(-300, 60, { cluster: 2 }),
      body(300, 60, { cluster: 2 }),
    ];
    settle(bodies, [], 1500, { ...DEFAULT_PARAMS, clusterK: 0.05 });
    const d = (i: number, j: number) => Math.hypot(bodies[i]!.x - bodies[j]!.x, bodies[i]!.y - bodies[j]!.y);
    const same = (d(0, 1) + d(2, 3)) / 2;
    const cross = (d(0, 2) + d(0, 3) + d(1, 2) + d(1, 3)) / 4;
    expect(same).toBeLessThan(cross);
  });

  it("weakens springs between clusters", () => {
    const run = (clusterB: number) => {
      const bodies = [body(-200, 0, { cluster: 1 }), body(200, 0, { cluster: clusterB })];
      settle(bodies, [{ source: 0, target: 1, weight: 1 }], 1500, { ...DEFAULT_PARAMS, clusterK: 0 });
      return bodies[1]!.x - bodies[0]!.x;
    };
    expect(run(2)).toBeGreaterThan(run(1) + 1);
  });

  it("limits speed", () => {
    const bodies = [body(0, 0), body(0.5, 0)];
    step(bodies, [], { ...DEFAULT_PARAMS, repulsion: 1e9, collisionPadding: -100 });
    const max = DEFAULT_PARAMS.maxSpeed * DEFAULT_PARAMS.dt;
    expect(Math.hypot(bodies[0]!.vx, bodies[0]!.vy)).toBeLessThanOrEqual(max + 1e-9);
  });

  it("settles faster with reduced-motion damping", () => {
    const run = (params: typeof DEFAULT_PARAMS) => {
      const bodies = cloud(20, 100);
      settle(bodies, [], 40, params);
      return kineticEnergy(bodies);
    };
    expect(run(REDUCED_MOTION_PARAMS)).toBeLessThan(run(DEFAULT_PARAMS));
  });
});
