import { opAt, type Carry } from "../engine/anchors.ts";
import type { SplitRow, UnifiedRow } from "../render/classic.ts";
import type { Region } from "../timeline/index.ts";
import type { ReviewComment, Side } from "../types/comments.ts";
import type { Note } from "../types/notes.ts";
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
  /** Watch mode changed these lines while the comment box was open. */
  outdated?: boolean;
  /** The note the comment will answer (see noteFor); null once the human detached it. */
  note?: string | null;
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

/** The changed op a selection is about (see opAt). */
export function opFor(ops: FileOps, sel: Selection): string | undefined {
  return opAt(ops, sel.side, sel.lines);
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

/**
 * Carries the draft's comments to a new version of the changeset (watch mode), by the rule of
 * engine/anchors.ts: lines follow their text and the op is resolved again from them. A comment
 * whose lines are gone stays in the draft, marked outdated, at its last place and without op; it
 * is sent like that, so the agent still gets it.
 */
export function carryComments(comments: readonly ReviewComment[], carry: Carry, files: readonly FileOps[]): ReviewComment[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  return comments.map((c) => {
    if (c.outdated) return c;
    const lines = carry(c.file, c.side, c.lines);
    const f = byPath.get(c.file);
    const { op: _op, ...rest } = c;
    if (!lines || !f) return { ...rest, outdated: true };
    const op = opAt(f, c.side, lines);
    return { ...rest, lines, ...(op ? { op } : {}) };
  });
}

/**
 * A draft restored after a reload may be from an earlier version of a watched changeset, with no
 * texts left to carry it by: comments whose file or lines are no longer there are marked outdated;
 * the others are kept as they are.
 */
export function checkComments(comments: readonly ReviewComment[], files: readonly FileOps[]): ReviewComment[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  return comments.map((c) => {
    if (c.outdated) return c;
    const f = byPath.get(c.file);
    if (f && c.lines.end <= f[c.side].lines && (c.op === undefined || f.ops.some((o) => o.id === c.op))) return c;
    const { op: _op, ...rest } = c;
    return { ...rest, outdated: true };
  });
}

/**
 * The note a comment on `sel` answers: a live note of the same file and side whose lines overlap
 * the selection (the note shown, `active`, if it is one of them, else the narrowest), or else the
 * note shown, when it is in the same file (a comment written while the tour stops on it).
 */
export function noteFor(notes: readonly Note[], sel: { file: string; side: Side; lines: LineRange }, active: string | null): string | undefined {
  const live = notes.filter((n) => !n.outdated && n.file === sel.file);
  const over = live.filter((n) => n.side === sel.side && n.lines.start <= sel.lines.end && sel.lines.start <= n.lines.end);
  if (active !== null && over.some((n) => n.id === active)) return active;
  const span = (n: Note) => n.lines.end - n.lines.start;
  const narrowest = over.reduce<Note | undefined>((best, n) => (best === undefined || span(n) < span(best) ? n : best), undefined);
  if (narrowest) return narrowest.id;
  return active !== null && live.some((n) => n.id === active) ? active : undefined;
}
