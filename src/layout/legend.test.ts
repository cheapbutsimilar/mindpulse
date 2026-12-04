import { describe, expect, it } from "vitest";
import { stepLegend } from "./legend";

describe("stepLegend", () => {
  it("keeps the level when the row fits", () => {
    expect(stepLegend(0, false)).toBe(0);
    expect(stepLegend(1, false)).toBe(1);
  });

  it("steps down one level at a time while the row overflows", () => {
    expect(stepLegend(0, true)).toBe(1);
    expect(stepLegend(1, true)).toBe(2);
  });

  it("stops at the most compact level the layout allows", () => {
    expect(stepLegend(2, true)).toBe(2);
    expect(stepLegend(1, true, 1)).toBe(1);
  });
});
