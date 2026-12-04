// Force-directed layout as plain functions over arrays of bodies.
// No DOM, no timers: everything here is unit tested in forces.test.ts.
// Default values are specified in DESIGN.md §6.3.

export interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Collision radius in world pixels. */
  r: number;
  cluster: number;
  /** Pinned bodies are moved only by the user. */
  pinned: boolean;
}

export interface Link {
  /** Indices into the body array. */
  source: number;
  target: number;
  weight: number;
}

export interface ForceParams {
  dt: number;
  repulsion: number;
  theta: number;
  minDistance: number;
  springK: number;
  springLength: number;
  /** Spring strength multiplier for links between different clusters. */
  crossClusterSpring: number;
  clusterK: number;
  centerK: number;
  collisionPadding: number;
  damping: number;
  maxSpeed: number;
}

export const DEFAULT_PARAMS: ForceParams = {
  dt: 1 / 60,
  repulsion: 9000,
  theta: 0.9,
  minDistance: 12,
  springK: 0.035,
  springLength: 104,
  crossClusterSpring: 0.3,
  clusterK: 0.03,
  centerK: 0.004,
  collisionPadding: 16,
  damping: 0.86,
  maxSpeed: 900,
};

/** Stronger damping for `prefers-reduced-motion`: settle without wobble. */
export const REDUCED_MOTION_PARAMS: ForceParams = { ...DEFAULT_PARAMS, damping: 0.6 };

// ----- Barnes–Hut quadtree --------------------------------------------------

export interface Quad {
  /** Centre and half-size of the square cell. */
  cx: number;
  cy: number;
  half: number;
  /** Number of bodies and their centre of mass. */
  mass: number;
  mx: number;
  my: number;
  /** Index of the single body in a leaf, or -1. */
  body: number;
  children: (Quad | null)[] | null;
}

function makeQuad(cx: number, cy: number, half: number): Quad {
  return { cx, cy, half, mass: 0, mx: 0, my: 0, body: -1, children: null };
}

function childIndex(quad: Quad, x: number, y: number): number {
  return (x >= quad.cx ? 1 : 0) + (y >= quad.cy ? 2 : 0);
}

function childFor(quad: Quad, index: number): Quad {
  const children = quad.children!;
  let child = children[index];
  if (!child) {
    const h = quad.half / 2;
    child = makeQuad(quad.cx + (index & 1 ? h : -h), quad.cy + (index & 2 ? h : -h), h);
    children[index] = child;
  }
  return child;
}

function insert(quad: Quad, bodies: readonly Body[], index: number, depth: number): void {
  const b = bodies[index]!;
  if (quad.mass === 0) {
    quad.body = index;
  } else if (depth >= 24) {
    // Coincident points: stop subdividing and treat the cell as one mass.
    quad.body = -1;
  } else {
    if (!quad.children) {
      quad.children = [null, null, null, null];
      const existing = quad.body;
      quad.body = -1;
      if (existing >= 0) {
        const e = bodies[existing]!;
        const child = childFor(quad, childIndex(quad, e.x, e.y));
        insert(child, bodies, existing, depth + 1);
      }
    }
    insert(childFor(quad, childIndex(quad, b.x, b.y)), bodies, index, depth + 1);
  }
  quad.mx = (quad.mx * quad.mass + b.x) / (quad.mass + 1);
  quad.my = (quad.my * quad.mass + b.y) / (quad.mass + 1);
  quad.mass += 1;
}

export function buildQuadtree(bodies: readonly Body[]): Quad | null {
  if (bodies.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of bodies) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x);
    maxY = Math.max(maxY, b.y);
  }
  const half = Math.max(maxX - minX, maxY - minY, 1) / 2 + 1;
  const root = makeQuad((minX + maxX) / 2, (minY + maxY) / 2, half);
  for (let i = 0; i < bodies.length; i++) insert(root, bodies, i, 0);
  return root;
}

/** Inverse-distance repulsion between two points, as a force on the first. */
function pointForce(
  x: number,
  y: number,
  ox: number,
  oy: number,
  mass: number,
  params: ForceParams,
  index: number,
): [number, number] {
  let dx = x - ox;
  let dy = y - oy;
  let dist = Math.hypot(dx, dy);
  if (dist < 1e-6) {
    // Coincident: push apart along a direction that depends only on the index.
    const angle = index * 2.399963229728653; // golden angle
    dx = Math.cos(angle);
    dy = Math.sin(angle);
    dist = 1;
  }
  const d = Math.max(dist, params.minDistance);
  const f = (params.repulsion * mass) / (d * d);
  return [(dx / dist) * f, (dy / dist) * f];
}

/** Repulsion on body `index` from every other body, approximated with θ. */
export function repulsionOn(
  root: Quad,
  bodies: readonly Body[],
  index: number,
  params: ForceParams,
): [number, number] {
  const b = bodies[index]!;
  let fx = 0;
  let fy = 0;
  const stack: Quad[] = [root];
  while (stack.length > 0) {
    const quad = stack.pop()!;
    if (quad.mass === 0) continue;
    if (!quad.children) {
      if (quad.body === index) continue;
      // A leaf holds one body, or several coincident ones (which may include
      // this body, so leave it out of the mass).
      const mass = quad.body >= 0 ? 1 : quad.mass - (quad.mx === b.x && quad.my === b.y ? 1 : 0);
      if (mass <= 0) continue;
      const [dx, dy] = pointForce(b.x, b.y, quad.mx, quad.my, mass, params, index);
      fx += dx;
      fy += dy;
      continue;
    }
    const dist = Math.hypot(b.x - quad.mx, b.y - quad.my);
    if ((quad.half * 2) / Math.max(dist, 1e-6) < params.theta) {
      const [dx, dy] = pointForce(b.x, b.y, quad.mx, quad.my, quad.mass, params, index);
      fx += dx;
      fy += dy;
    } else {
      for (const child of quad.children) if (child) stack.push(child);
    }
  }
  return [fx, fy];
}

/** Exact O(n²) repulsion. Used as the reference in tests. */
export function repulsionBruteForce(
  bodies: readonly Body[],
  index: number,
  params: ForceParams,
): [number, number] {
  const b = bodies[index]!;
  let fx = 0;
  let fy = 0;
  for (let j = 0; j < bodies.length; j++) {
    if (j === index) continue;
    const o = bodies[j]!;
    const [dx, dy] = pointForce(b.x, b.y, o.x, o.y, 1, params, index);
    fx += dx;
    fy += dy;
  }
  return [fx, fy];
}

// ----- individual forces ----------------------------------------------------

/** Hooke spring along a link, as a force on the source (negate for target). */
export function springForce(a: Body, b: Body, weight: number, params: ForceParams): [number, number] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) return [0, 0];
  const rest = params.springLength + a.r + b.r;
  const k = params.springK * Math.sqrt(Math.min(Math.max(weight, 0), 4));
  const f = k * (dist - rest);
  return [(dx / dist) * f, (dy / dist) * f];
}

/** Centre of mass per cluster. */
export function clusterCentroids(bodies: readonly Body[]): Map<number, { x: number; y: number; n: number }> {
  const out = new Map<number, { x: number; y: number; n: number }>();
  for (const b of bodies) {
    const c = out.get(b.cluster);
    if (c) {
      c.x += b.x;
      c.y += b.y;
      c.n += 1;
    } else {
      out.set(b.cluster, { x: b.x, y: b.y, n: 1 });
    }
  }
  for (const c of out.values()) {
    c.x /= c.n;
    c.y /= c.n;
  }
  return out;
}

/** Push overlapping bodies apart by half the overlap each. Pinned bodies stay. */
export function resolveCollisions(bodies: Body[], padding: number): void {
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i]!;
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j]!;
      const min = a.r + b.r + padding;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let dist = Math.hypot(dx, dy);
      if (dist >= min) continue;
      if (dist < 1e-6) {
        const angle = (i * 31 + j) * 2.399963229728653;
        dx = Math.cos(angle);
        dy = Math.sin(angle);
        dist = 1;
      }
      const overlap = min - Math.hypot(b.x - a.x, b.y - a.y);
      const ux = dx / dist;
      const uy = dy / dist;
      const shareA = a.pinned ? 0 : b.pinned ? 1 : 0.5;
      const shareB = b.pinned ? 0 : a.pinned ? 1 : 0.5;
      a.x -= ux * overlap * shareA;
      a.y -= uy * overlap * shareA;
      b.x += ux * overlap * shareB;
      b.y += uy * overlap * shareB;
    }
  }
}

export function kineticEnergy(bodies: readonly Body[]): number {
  let sum = 0;
  for (const b of bodies) if (!b.pinned) sum += b.vx * b.vx + b.vy * b.vy;
  return sum / 2;
}

// ----- integration ----------------------------------------------------------

/**
 * Advance the layout by one fixed step, mutating `bodies`.
 *
 * Forces are accelerations per step at 60 Hz (unit mass), so the constants in
 * DESIGN.md read as "pixels per frame²".
 */
export function step(bodies: Body[], links: readonly Link[], params: ForceParams = DEFAULT_PARAMS): void {
  const n = bodies.length;
  if (n === 0) return;
  const ax = new Float64Array(n);
  const ay = new Float64Array(n);

  const tree = buildQuadtree(bodies);
  if (tree) {
    for (let i = 0; i < n; i++) {
      const [fx, fy] = repulsionOn(tree, bodies, i, params);
      ax[i] = fx;
      ay[i] = fy;
    }
  }

  for (const link of links) {
    const a = bodies[link.source];
    const b = bodies[link.target];
    if (!a || !b) continue;
    let [fx, fy] = springForce(a, b, link.weight, params);
    if (a.cluster !== b.cluster) {
      // Links across clusters pull less, so clusters stay apart on screen.
      fx *= params.crossClusterSpring;
      fy *= params.crossClusterSpring;
    }
    ax[link.source]! += fx;
    ay[link.source]! += fy;
    ax[link.target]! -= fx;
    ay[link.target]! -= fy;
  }

  const centroids = clusterCentroids(bodies);
  for (let i = 0; i < n; i++) {
    const b = bodies[i]!;
    const c = centroids.get(b.cluster);
    if (c && c.n > 1) {
      ax[i]! += (c.x - b.x) * params.clusterK;
      ay[i]! += (c.y - b.y) * params.clusterK;
    }
    ax[i]! -= b.x * params.centerK;
    ay[i]! -= b.y * params.centerK;
  }

  const scale = params.dt * 60;
  const maxStep = params.maxSpeed * params.dt;
  for (let i = 0; i < n; i++) {
    const b = bodies[i]!;
    if (b.pinned) {
      b.vx = 0;
      b.vy = 0;
      continue;
    }
    b.vx = (b.vx + ax[i]! * scale) * params.damping;
    b.vy = (b.vy + ay[i]! * scale) * params.damping;
    const speed = Math.hypot(b.vx, b.vy);
    if (speed > maxStep) {
      b.vx = (b.vx / speed) * maxStep;
      b.vy = (b.vy / speed) * maxStep;
    }
    b.x += b.vx * scale;
    b.y += b.vy * scale;
  }

  resolveCollisions(bodies, params.collisionPadding);
}
