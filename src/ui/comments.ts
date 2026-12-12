import type { SplitRow, UnifiedRow } from "../render/classic.ts";
import type { Region } from "../timeline/index.ts";
import type { ReviewComment, Side } from "../types/comments.ts";
import type { FileOps, LineRange } from "../types/ops.ts";

/**
 * Pure helpers for the comment UI: which file line a click on a canvas row means, which op a
 * selection is about, and the draft's bookkeeping. No DOM here, so tests can run them.
 */

export interface LinePick {
  side: Side;
  line: number;
}

/** A selection of lines on one side of one file, waiting for a comment. */
export interface Selection {
  file: string;
  side: Side;
  lines: LineRange;
}

/**
 * Morph rows show before lines at the start and after lines at the end; mid-way, the row means
 * whichever side the gutter mostly shows. Fold rows (number 0) are not lines.
 */
export function pickMorph(numbers: { before: number[]; after: number[] }, row: number, t: number): LinePick | null {
  const side: Side = t < 0.5 ? "before" : "after";
  const n = numbers[side][row];
  return n ? { side, line: n } : null;
}

/** A unified row: a deleted line is a before line; anything else is the after line. */
export function pickUnified(rows: readonly UnifiedRow[], row: number): LinePick | null {
  const r = rows[row];
  if (!r) return null;
  if (r.after !== null) return { side: "after", line: r.after };
  return r.before !== null ? { side: "before", line: r.before } : null;
}

/** A split row: the left half is the before side, the right half the after side. */
export function pickSplit(rows: readonly SplitRow[], row: number, right: boolean): LinePick | null {
  const c = rows[row]?.[right ? "right" : "left"];
  return c ? { side: right ? "after" : "before", line: c.line } : null;
}

/** Extends a selection to a newly picked line of the same file and side; otherwise starts over. */
export function select(prev: Selection | null, file: string, pick: LinePick, extend: boolean): Selection {
  if (extend && prev && prev.file === file && prev.side === pick.side) {
    return { file, side: pick.side, lines: { start: Math.min(prev.lines.start, pick.line), end: Math.max(prev.lines.end, pick.line) } };
  }
  return { file, side: pick.side, lines: { start: pick.line, end: pick.line } };
}

/** The whole region on its after side, or its before side when nothing is left after. */
export function regionSelection(file: string, r: Region): Selection | null {
  if (r.after.end >= r.after.start) return { file, side: "after", lines: { ...r.after } };
  if (r.before.end >= r.before.start) return { file, side: "before", lines: { ...r.before } };
  return null;
}

/**
 * The changed op a selection is about: the smallest changed op whose range on that side overlaps
 * the selection, when exactly one smallest one does. Unchanged lines have no op.
 */
export function opFor(ops: FileOps, sel: Selection): string | undefined {
  let best: { id: string; size: number } | undefined;
  let tie = false;
  for (const o of ops.ops) {
    if (o.kind === "same" || o.kind === "rename") continue;
    const r = o[sel.side];
    if (!r || r.end < sel.lines.start || r.start > sel.lines.end) continue;
    const size = r.end - r.start;
    if (!best || size < best.size) {
      best = { id: o.id, size };
      tie = false;
    } else if (size === best.size) {
      tie = true;
    }
  }
  return best && !tie ? best.id : undefined;
}

export function lineLabel(c: { side: Side; lines: LineRange }): string {
  const l = c.lines.start === c.lines.end ? `L${c.lines.start}` : `L${c.lines.start}–${c.lines.end}`;
  return `${c.side} ${l}`;
}

/** Comments are kept sorted by file order, then side (before first), then line. */
export function sortComments(comments: ReviewComment[], fileOrder: readonly string[]): ReviewComment[] {
  const idx = new Map(fileOrder.map((p, i) => [p, i]));
  return [...comments].sort(
    (a, b) =>
      (idx.get(a.file) ?? 0) - (idx.get(b.file) ?? 0) ||
      (a.side === b.side ? 0 : a.side === "before" ? -1 : 1) ||
      a.lines.start - b.lines.start ||
      a.lines.end - b.lines.end,
  );
}
