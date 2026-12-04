// How much of the window the floating chrome covers, from the layout tokens
// (DESIGN.md §4). The canvas camera fits the graph into what is left. Pure.

import type { Insets } from "../render/camera";
import type { LayoutTokens } from "../render/theme";

export const NARROW_MAX = 720;
/** Share of the window the transcript panel may take. Mirrors `min(var(--panel-w), 38vw)`. */
export const PANEL_MAX_SHARE = 0.38;
/** Height of the legend row at the bottom. */
export const DOCK_H = 32;

export interface ChromeState {
  /** Window width in CSS pixels. */
  width: number;
  transcriptOpen: boolean;
  detailOpen: boolean;
}

export function isNarrow(width: number): boolean {
  return width <= NARROW_MAX;
}

export function transcriptWidth(tokens: LayoutTokens, width: number): number {
  return Math.min(tokens.panelW, width * PANEL_MAX_SHARE);
}

export function chromeInsets(tokens: LayoutTokens, state: ChromeState): Insets {
  const { gap, barH, detailW, sheetPeek } = tokens;
  if (isNarrow(state.width)) {
    // Two bar rows on top; the collapsed sheet and the legend at the bottom.
    // The expanded sheet and the detail sheet cover the graph on purpose.
    return {
      top: gap + barH + gap + barH + gap,
      right: 0,
      bottom: sheetPeek + gap + DOCK_H + gap,
      left: 0,
    };
  }
  return {
    top: gap + barH + gap,
    right: state.detailOpen ? gap + detailW + gap : gap,
    bottom: gap + DOCK_H + gap,
    left: state.transcriptOpen ? gap + transcriptWidth(tokens, state.width) + gap : gap,
  };
}
