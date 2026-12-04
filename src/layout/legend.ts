// How much the legend says, chosen from how much room it has (DESIGN.md §8).

/** 0: full chips. 1: tight chips. 2: glyphs only, names kept for assistive technology. */
export type LegendLevel = 0 | 1 | 2;

export const LEGEND_LEVELS = 3;

/**
 * The next level to try. The legend starts full whenever its room changes and
 * steps down while its single row still overflows; `last` is the most compact
 * level this layout may use.
 */
export function stepLegend(level: LegendLevel, overflowing: boolean, last: LegendLevel = 2): LegendLevel {
  if (!overflowing || level >= last) return level;
  return (level + 1) as LegendLevel;
}
