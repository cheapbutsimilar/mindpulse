import { describe, expect, it } from "vitest";
import {
  LABEL_OPTIONS,
  type LabelItem,
  SLOT_COUNT,
  layoutLabels,
  labelFloor,
  minLabelWeight,
  rectHitsDisc,
  rectsOverlap,
  slotPlacement,
} from "./labels";

function item(id: number, x: number, y: number, extra: Partial<LabelItem> = {}): LabelItem {
  return { id, x, y, r: 15, w: 60, h: 14, priority: 1, force: false, ...extra };
}

const discsOf = (items: LabelItem[]) => items.map(({ id, x, y, r }) => ({ id, x, y, r }));

describe("slotPlacement", () => {
  const node = item(1, 100, 100);

  it("puts the default label centred below the node", () => {
    const { rect, leader } = slotPlacement(node, 0);
    expect(rect).toEqual({ x: 70, y: 100 + 15 + LABEL_OPTIONS.nearGap, w: 60, h: 14 });
    expect(leader).toBeNull();
  });

  it("keeps every slot clear of its own node", () => {
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const { rect } = slotPlacement(node, slot);
      expect(rectHitsDisc(rect, node), `slot ${slot}`).toBe(false);
    }
  });

  it("gives far slots a leader line from the rim towards the label", () => {
    const { rect, leader } = slotPlacement(node, 6); // east
    expect(leader).not.toBeNull();
    expect(leader!.x0).toBeCloseTo(100 + 15 + 2);
    expect(leader!.x1).toBeLessThan(rect.x);
    expect(leader!.x1).toBeGreaterThan(leader!.x0);
    expect(rect.y + rect.h / 2).toBeCloseTo(100);
  });
});

describe("overlap tests", () => {
  it("rectangles", () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    expect(rectsOverlap(a, { x: 9, y: 9, w: 10, h: 10 })).toBe(true);
    expect(rectsOverlap(a, { x: 11, y: 0, w: 10, h: 10 })).toBe(false);
    expect(rectsOverlap(a, { x: 11, y: 0, w: 10, h: 10 }, 2)).toBe(true);
  });

  it("rectangle against disc", () => {
    const rect = { x: 0, y: 0, w: 40, h: 10 };
    expect(rectHitsDisc(rect, { x: 20, y: 5, r: 1 })).toBe(true);
    expect(rectHitsDisc(rect, { x: 50, y: 5, r: 9 })).toBe(false);
    expect(rectHitsDisc(rect, { x: 50, y: 5, r: 9 }, 2)).toBe(true);
    expect(rectHitsDisc(rect, { x: 47, y: 17, r: 9 })).toBe(false); // corner, 9.9 away
  });
});

describe("layoutLabels", () => {
  it("leaves isolated labels in the default slot", () => {
    const items = [item(1, 0, 0), item(2, 400, 0)];
    const out = layoutLabels(items, discsOf(items));
    expect(out.get(1)!.slot).toBe(0);
    expect(out.get(2)!.slot).toBe(0);
  });

  it("moves the lighter of two colliding labels to another slot", () => {
    // Side by side: the default labels below would overlap.
    const items = [item(1, 0, 0, { priority: 5 }), item(2, 50, 0, { priority: 1 })];
    const out = layoutLabels(items, discsOf(items));
    expect(out.get(1)!.slot).toBe(0);
    expect(out.get(2)!.slot).not.toBe(0);
    expect(rectsOverlap(out.get(1)!.rect, out.get(2)!.rect)).toBe(false);
  });

  it("never lets placed labels overlap each other or another node", () => {
    // A tight 5 x 4 grid.
    const items: LabelItem[] = [];
    for (let i = 0; i < 20; i++) items.push(item(i + 1, (i % 5) * 64, Math.floor(i / 5) * 58, { priority: 20 - i }));
    const discs = discsOf(items);
    const out = layoutLabels(items, discs);
    const placed = [...out.entries()];
    expect(placed.length).toBeGreaterThan(0);
    for (const [id, a] of placed) {
      for (const [otherId, b] of placed) {
        if (id < otherId) expect(rectsOverlap(a.rect, b.rect), `${id} vs ${otherId}`).toBe(false);
      }
      for (const disc of discs) {
        if (disc.id !== id) expect(rectHitsDisc(a.rect, disc), `${id} vs node ${disc.id}`).toBe(false);
      }
    }
  });

  it("hides the lowest priorities when there is no room, and keeps the highest", () => {
    // Nine nodes on one spot cannot all be labelled.
    const items = Array.from({ length: 40 }, (_, i) => item(i + 1, (i % 8) * 34, Math.floor(i / 8) * 34, { priority: i }));
    const out = layoutLabels(items, discsOf(items));
    expect(out.size).toBeLessThan(items.length);
    expect(out.has(40)).toBe(true);
  });

  it("always shows a forced label, flagged when it has to overlap", () => {
    const items = Array.from({ length: 40 }, (_, i) => item(i + 1, (i % 8) * 34, Math.floor(i / 8) * 34, { priority: i }));
    const centre = 20;
    const without = layoutLabels(items, discsOf(items));
    expect(without.has(centre)).toBe(false);

    const forced = items.map((it) => (it.id === centre ? { ...it, force: true } : it));
    const out = layoutLabels(forced, discsOf(forced));
    expect(out.has(centre)).toBe(true);
    expect(out.get(centre)!.overlapping).toBe(true);
  });

  it("places forced labels before heavier ones", () => {
    const items = [item(1, 0, 0, { priority: 99 }), item(2, 50, 0, { priority: 1, force: true })];
    const out = layoutLabels(items, discsOf(items));
    expect(out.get(2)!.slot).toBe(0);
    expect(out.get(1)!.slot).not.toBe(0);
  });

  it("keeps last frame's slot while it is still free", () => {
    const items = [item(1, 0, 0, { previous: 2 })];
    expect(layoutLabels(items, discsOf(items)).get(1)!.slot).toBe(2);

    // The remembered slot is now covered by another node.
    const blocked = [item(1, 0, 0, { previous: 2 }), item(2, 60, 0, { w: 1, h: 1 })];
    expect(layoutLabels(blocked, discsOf(blocked)).get(1)!.slot).not.toBe(2);
  });
});

describe("minLabelWeight", () => {
  it("thins labels out as the view zooms out", () => {
    expect(minLabelWeight(1)).toBe(0);
    expect(minLabelWeight(0.6)).toBe(0);
    expect(minLabelWeight(0.5)).toBe(2);
    expect(minLabelWeight(0.3)).toBe(3.5);
  });
});

describe("labelFloor", () => {
  const weights = [9, 8, 7, 6, 5, 4, 3, 2, 1, 1, 1, 1];

  it("is the zoom threshold when enough nodes clear it", () => {
    expect(labelFloor(weights, 0.5, 3)).toBe(2);
    expect(labelFloor(weights, 1, 3)).toBe(0);
  });

  it("drops to the keep-th heaviest weight when the threshold would hide them", () => {
    expect(labelFloor([1, 1, 1, 0.5, 0.4, 0.2], 0.3, 3)).toBe(1);
    expect(labelFloor(weights, 0.3, 8)).toBe(2);
  });

  it("lets every label through on a small map", () => {
    expect(labelFloor([1, 2], 0.2)).toBe(0);
    expect(labelFloor([], 0.2)).toBe(3.5);
  });
});

describe("label spacing", () => {
  it("counts labels closer than the horizontal gap as overlapping", () => {
    const a = { x: 0, y: 0, w: 40, h: 14 };
    expect(rectsOverlap(a, { x: 46, y: 0, w: 40, h: 14 }, 10, 3)).toBe(true);
    expect(rectsOverlap(a, { x: 51, y: 0, w: 40, h: 14 }, 10, 3)).toBe(false);
    // Stacked labels only need the smaller vertical clearance.
    expect(rectsOverlap(a, { x: 0, y: 18, w: 40, h: 14 }, 10, 3)).toBe(false);
  });

  it("never places two labels side by side within the gap", () => {
    // Two small nodes whose labels below would nearly touch.
    const items = [item(1, 100, 100, { r: 6, w: 44, priority: 2 }), item(2, 148, 100, { r: 6, w: 44 })];
    const placed = layoutLabels(items, discsOf(items));
    const a = placed.get(1);
    const b = placed.get(2);
    expect(a).toBeDefined();
    if (a && b) expect(rectsOverlap(a.rect, b.rect, 10, 3)).toBe(false);
  });

  it("checks dimmed, low-priority labels like any other and hides one that has no room", () => {
    const crowd = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) =>
      item(i, 100 + (i % 3) * 34, 100 + Math.floor(i / 3) * 34, { r: 12, w: 70, priority: i === 4 ? 0.01 : 5 }),
    );
    const placed = layoutLabels(crowd, discsOf(crowd));
    const rects = [...placed.values()].map((p) => p.rect);
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) expect(rectsOverlap(rects[i]!, rects[j]!, 10, 3)).toBe(false);
  });
});
