// Label placement with collision avoidance. Pure functions, in screen pixels.
// Tested in labels.test.ts. See DESIGN.md §7.3.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Disc {
  x: number;
  y: number;
  r: number;
}

export interface LabelItem {
  id: number;
  /** Node centre and radius on screen. */
  x: number;
  y: number;
  r: number;
  /** Text size. */
  w: number;
  h: number;
  /** Higher places first. */
  priority: number;
  /** Selected, hovered or focused: always shown, even when it overlaps. */
  force: boolean;
  /** The slot used last frame, tried first so that labels do not jump. */
  previous?: number;
}

export interface Leader {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Placement {
  slot: number;
  rect: Rect;
  /** Set for the far slots: a line from the node's rim to the label. */
  leader: Leader | null;
  /** True when a forced label had to overlap something. */
  overlapping: boolean;
}

export interface LabelOptions {
  /** Distance from the rim for the four near slots. */
  nearGap: number;
  /** Distance from the rim for the eight far slots. */
  farGap: number;
  /** Clearance kept around other nodes, and above and below other labels. */
  pad: number;
  /** Clearance kept beside another label, so two names never read as one phrase. */
  gapX: number;
}

export const LABEL_OPTIONS: LabelOptions = { nearGap: 6, farGap: 20, pad: 3, gapX: 10 };

export const NEAR_SLOTS = 4;
export const SLOT_COUNT = 12;

const SQRT1_2 = Math.SQRT1_2;
/** Far slot directions, starting below and going round: S, SE, E, NE, N, NW, W, SW. */
const FAR_DIRS: readonly (readonly [number, number])[] = [
  [0, 1],
  [SQRT1_2, SQRT1_2],
  [1, 0],
  [SQRT1_2, -SQRT1_2],
  [0, -1],
  [-SQRT1_2, -SQRT1_2],
  [-1, 0],
  [-SQRT1_2, SQRT1_2],
];

/** Where the text rectangle goes for a slot. Slots 0–3 are below, above, right, left. */
export function slotPlacement(item: LabelItem, slot: number, options: LabelOptions = LABEL_OPTIONS): Placement {
  const { x, y, r, w, h } = item;
  const near = r + options.nearGap;
  switch (slot) {
    case 0:
      return placed(slot, { x: x - w / 2, y: y + near, w, h }, null);
    case 1:
      return placed(slot, { x: x - w / 2, y: y - near - h, w, h }, null);
    case 2:
      return placed(slot, { x: x + near, y: y - h / 2, w, h }, null);
    case 3:
      return placed(slot, { x: x - near - w, y: y - h / 2, w, h }, null);
  }
  const [dx, dy] = FAR_DIRS[(slot - NEAR_SLOTS) % FAR_DIRS.length]!;
  const far = r + options.farGap;
  const ax = x + dx * far;
  const ay = y + dy * far;
  // The rectangle hangs off the anchor, away from the node.
  const rect = { x: ax - hang(dx) * w, y: ay - hang(dy) * h, w, h };
  const leader = { x0: x + dx * (r + 2), y0: y + dy * (r + 2), x1: x + dx * (far - 3), y1: y + dy * (far - 3) };
  return placed(slot, rect, leader);
}

/** Share of the rectangle that lies before the anchor along one axis. */
function hang(direction: number): number {
  if (direction > 0.1) return 0;
  if (direction < -0.1) return 1;
  return 0.5;
}

function placed(slot: number, rect: Rect, leader: Leader | null): Placement {
  return { slot, rect, leader, overlapping: false };
}

export function rectsOverlap(a: Rect, b: Rect, padX = 0, padY = padX): boolean {
  return a.x < b.x + b.w + padX && b.x < a.x + a.w + padX && a.y < b.y + b.h + padY && b.y < a.y + a.h + padY;
}

export function rectHitsDisc(rect: Rect, disc: Disc, pad = 0): boolean {
  const nx = Math.min(Math.max(disc.x, rect.x), rect.x + rect.w);
  const ny = Math.min(Math.max(disc.y, rect.y), rect.y + rect.h);
  const reach = disc.r + pad;
  return (disc.x - nx) ** 2 + (disc.y - ny) ** 2 < reach * reach;
}

/**
 * Place labels one by one, highest priority first, each in the first slot
 * that is clear of the labels already placed and of every other node. A label
 * with no free slot is left out, unless it is forced.
 */
export function layoutLabels(
  items: readonly LabelItem[],
  discs: readonly (Disc & { id: number })[],
  options: LabelOptions = LABEL_OPTIONS,
): Map<number, Placement> {
  const order = [...items].sort((a, b) => Number(b.force) - Number(a.force) || b.priority - a.priority || a.id - b.id);
  const taken: Rect[] = [];
  const out = new Map<number, Placement>();

  for (const item of order) {
    const slots: number[] = [];
    if (item.previous !== undefined && item.previous >= 0 && item.previous < SLOT_COUNT) slots.push(item.previous);
    for (let slot = 0; slot < SLOT_COUNT; slot++) if (slot !== item.previous) slots.push(slot);

    let chosen: Placement | null = null;
    for (const slot of slots) {
      const candidate = slotPlacement(item, slot, options);
      const blocked =
        taken.some((rect) => rectsOverlap(candidate.rect, rect, options.gapX, options.pad)) ||
        discs.some((disc) => disc.id !== item.id && rectHitsDisc(candidate.rect, disc, options.pad));
      if (!blocked) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen && item.force) {
      chosen = { ...slotPlacement(item, slots[0]!, options), overlapping: true };
    }
    if (chosen) {
      taken.push(chosen.rect);
      out.set(item.id, chosen);
    }
  }
  return out;
}

/** Lightest weight that still gets a label at zoom `k`, unless highlighted. */
export function minLabelWeight(k: number): number {
  if (k >= 0.6) return 0;
  if (k >= 0.4) return 2;
  return 3.5;
}

/** Labels that survive any zoom level: the heaviest few always get a chance. */
export const LABEL_KEEP = 10;

/**
 * Weight a label needs at zoom `k`. Zoomed out the bar rises, but never above
 * the `keep`-th heaviest node, so a small or distant map still names its main
 * concepts and collision avoidance decides the rest.
 */
export function labelFloor(weights: readonly number[], k: number, keep = LABEL_KEEP): number {
  const floor = minLabelWeight(k);
  if (floor === 0 || weights.length === 0) return floor;
  if (weights.length <= keep) return 0;
  const sorted = [...weights].sort((a, b) => b - a);
  return Math.min(floor, sorted[keep - 1] ?? 0);
}
