/** Every animation timing knob lives here. Windows are [start, end] fractions of t ∈ [0, 1]. */
export interface TimelineConfig {
  /** Columns per tab when laying out glyphs. */
  tabSize: number;
  /** Deleted tokens fade out. */
  fadeOut: readonly [number, number];
  /** Everything that survives travels to its new place. */
  travel: readonly [number, number];
  /** Inserted tokens fade in. */
  fadeIn: readonly [number, number];
  /** Swapped identifiers cross-fade while travelling. */
  swapOut: readonly [number, number];
  swapIn: readonly [number, number];
  /** How far (in columns) moved blocks swing out to the right at the middle of their arc. */
  arc: number;
  /** Playback: milliseconds for t to go from 0 to 1. */
  playMs: number;
  /** Scrubbing: how far one arrow-key press moves t. */
  scrubStep: number;
}

export const DEFAULT_TIMELINE: TimelineConfig = {
  tabSize: 4,
  fadeOut: [0, 0.3],
  travel: [0.2, 0.8],
  fadeIn: [0.7, 1],
  swapOut: [0.3, 0.6],
  swapIn: [0.4, 0.7],
  arc: 6,
  playMs: 2400,
  scrubStep: 0.05,
};
