import { describe, expect, it } from "vitest";
import { fitWithin, worldToScreen } from "../render/camera";
import { DOCK_H, chromeInsets, isNarrow, transcriptWidth } from "./insets";

const tokens = { gap: 12, barH: 48, panelW: 340, detailW: 320, sheetPeek: 76 };

describe("chromeInsets", () => {
  it("covers the bar, the open panels and the legend on a wide window", () => {
    const insets = chromeInsets(tokens, { width: 1280, transcriptOpen: true, detailOpen: true });
    expect(insets).toEqual({ top: 72, left: 364, right: 344, bottom: 12 + DOCK_H + 12 });
  });

  it("gives the space back when a panel closes", () => {
    const closed = chromeInsets(tokens, { width: 1280, transcriptOpen: false, detailOpen: false });
    expect(closed.left).toBe(12);
    expect(closed.right).toBe(12);
  });

  it("caps the transcript at 38% of the window", () => {
    expect(transcriptWidth(tokens, 1280)).toBe(340);
    expect(transcriptWidth(tokens, 800)).toBeCloseTo(304);
    const insets = chromeInsets(tokens, { width: 800, transcriptOpen: true, detailOpen: false });
    expect(insets.left).toBeCloseTo(12 + 304 + 12);
  });

  it("uses top and bottom only on a narrow window, whatever is open", () => {
    const phone = { ...tokens, gap: 8 };
    expect(isNarrow(720)).toBe(true);
    expect(isNarrow(721)).toBe(false);
    const a = chromeInsets(phone, { width: 390, transcriptOpen: false, detailOpen: false });
    const b = chromeInsets(phone, { width: 390, transcriptOpen: true, detailOpen: true });
    expect(a).toEqual(b);
    expect(a).toEqual({ top: 8 + 48 + 8 + 48 + 8, right: 0, bottom: 76 + 8 + DOCK_H + 8, left: 0 });
  });

  it("opening the detail panel moves the fitted graph left, out from under it", () => {
    const points = [
      { x: -200, y: -100 },
      { x: 200, y: 100 },
    ];
    const viewport = { width: 1280, height: 800 };
    const centreX = (detailOpen: boolean) => {
      const insets = chromeInsets(tokens, { width: 1280, transcriptOpen: true, detailOpen });
      return worldToScreen({ x: 0, y: 0 }, fitWithin(points, viewport, insets, 28), viewport).x;
    };
    expect(centreX(true)).toBeLessThan(centreX(false) - 100);
    // The right-most point stays clear of the panel.
    const insets = chromeInsets(tokens, { width: 1280, transcriptOpen: true, detailOpen: true });
    const right = worldToScreen(points[1]!, fitWithin(points, viewport, insets, 28), viewport).x;
    expect(right).toBeLessThanOrEqual(1280 - insets.right - 27);
  });
});
