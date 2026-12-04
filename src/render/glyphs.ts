// One glyph per node kind, shared by the canvas (Path2D) and the DOM (SVG),
// so the mark inside a node is the mark in the legend and the detail panel.
// 24px view box, 1.5px strokes, like Icons.tsx. See DESIGN.md §2.3.

import type { NodeKind } from "../types";

export interface Glyph {
  /** SVG path data in a 24 x 24 box, centred on 12,12. */
  d: string;
  /** Filled shape (true) or stroked line (false). */
  filled: boolean;
}

export const GLYPH_BOX = 24;
/** Half the size of the drawn part of the box. */
export const GLYPH_EXTENT = 6;
export const GLYPH_STROKE = 1.75;

export const KIND_GLYPH: Record<NodeKind, Glyph> = {
  // Filled dot.
  Topic: { d: "M12 8.6a3.4 3.4 0 1 0 0 6.8a3.4 3.4 0 1 0 0-6.8z", filled: true },
  // Check mark.
  Decision: { d: "M6.4 12.6l3.7 3.7l7.5-8.3", filled: false },
  // Arrow.
  Action: { d: "M6 12h12M13.2 7.2l4.8 4.8l-4.8 4.8", filled: false },
  // Question mark. The zero-length segment is the dot (round caps).
  Question: { d: "M8.9 9.3a3.1 3.1 0 1 1 4.6 2.7c-.9.5-1.5 1.1-1.5 2.2M12 17.7h.01", filled: false },
  // Exclamation mark.
  Risk: { d: "M12 6.2v7.3M12 17.7h.01", filled: false },
};
