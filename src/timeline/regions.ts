import type { Side } from "../types/comments.ts";
import type { DiffResult, LineRange, Op } from "../types/ops.ts";
import type { MorphPlan, PlannedBand, PlannedGlyph } from "./plan.ts";

/**
 * A self-contained slice of a file: a window of before lines and a window of after lines such that
 * every changed line in one window has its counterpart in the other. Morphing just the window is
 * then the same as morphing the whole file and looking through it. Windows are 1-based inclusive;
 * an empty window has `end = start - 1`.
 */
export interface Region {
  before: LineRange;
  after: LineRange;
  /** Ids of the changed top-level ops inside the region, in after order. */
  ops: string[];
  /** Changed lines inside the region, by what happened to them. */
  lines: RegionLines;
  /**
   * Long runs of unchanged lines inside the region that are shown folded, as one "⋯ n unchanged
   * lines" row, so a move does not travel over pages of untouched code. Ordered; both ranges have
   * the same length.
   */
  folds: Array<{ before: LineRange; after: LineRange }>;
}

export interface RegionLines {
  deleted: number;
  inserted: number;
  moved: number;
  edited: number;
  /** The part of `edited` whose only change is renamed identifiers, on lines that stay whole. */
  renamed: number;
  shifted: number;
}

export const REGIONS = {
  /** Unchanged lines shown around each region. */
  context: 3,
  /** Unchanged runs inside a region are folded when at least this many lines would be hidden
   *  (`context` lines stay visible at each end of the run). */
  foldMin: 4,
  /** Files whose longer side has at most this many lines are shown whole. */
  smallFile: 80,
  /** A region is shown as a classic diff by default when real deletions + insertions make up at
   *  least this share of its changed lines... */
  classicChurn: 0.75,
  /** ...and it has at least this many deleted and this many inserted lines. */
  classicMinLines: 3,
};

interface Win {
  start: number;
  end: number;
}

const len = (w: Win) => Math.max(0, w.end - w.start + 1);
const empty = (w: Win) => w.end < w.start;
const overlaps = (a: Win, b: Win) => !empty(a) && !empty(b) && a.start <= b.end && b.start <= a.end;

function grow(w: Win, start: number, end: number, max: number): boolean {
  start = Math.max(1, start);
  end = Math.min(max, end);
  if (end < start) return false;
  if (empty(w)) {
    w.start = start;
    w.end = end;
    return true;
  }
  const changed = start < w.start || end > w.end;
  w.start = Math.min(w.start, start);
  w.end = Math.max(w.end, end);
  return changed;
}

type Ranged = Op & { before: LineRange | null; after: LineRange | null };

/** Top-level ops that own lines, plus, for moves, where the block's gap and landing spot are. */
interface Unit {
  op: Ranged;
  /** For moves: after line just before the spot the block left (0 = top of file). */
  gapAfter?: number;
  /** For moves: before line just before the spot the block lands (0 = top of file). */
  landBefore?: number;
}

function units(diff: DiffResult): Unit[] {
  const top = diff.ops.filter((o): o is Ranged => o.parent === undefined && o.kind !== "rename");
  const spine = top.filter((o) => o.kind !== "move");
  return top.map((op) => {
    if (op.kind !== "move") return { op };
    let gapAfter = 0;
    let landBefore = 0;
    for (const s of spine) {
      if (s.before && s.after && s.before.end < op.before.start) gapAfter = Math.max(gapAfter, s.after.end);
      if (s.before && s.after && s.after.end < op.after.start) landBefore = Math.max(landBefore, s.before.end);
    }
    return { op, gapAfter, landBefore };
  });
}

/** Grow both windows until neither has a line whose counterpart is outside the other. */
function close(us: Unit[], B: Win, A: Win, nB: number, nA: number): void {
  for (let changed = true; changed; ) {
    changed = false;
    for (const { op, gapAfter, landBefore } of us) {
      const b = op.before;
      const a = op.after;
      const hitB = b !== null && overlaps(b, B);
      const hitA = a !== null && overlaps(a, A);
      if (!hitB && !hitA) continue;
      if (op.kind === "same" && b && a) {
        // Identical lines map 1:1: only the part inside a window needs its counterpart.
        const d = a.start - b.start;
        if (hitB) changed = grow(A, Math.max(b.start, B.start) + d, Math.min(b.end, B.end) + d, nA) || changed;
        if (hitA) changed = grow(B, Math.max(a.start, A.start) - d, Math.min(a.end, A.end) - d, nB) || changed;
        continue;
      }
      if (b) changed = grow(B, b.start, b.end, nB) || changed;
      if (a) changed = grow(A, a.start, a.end, nA) || changed;
      // A move must show the stretch it travels over: include its gap and its landing spot.
      if (gapAfter !== undefined) changed = grow(A, gapAfter, gapAfter + 1, nA) || changed;
      if (landBefore !== undefined) changed = grow(B, landBefore, landBefore + 1, nB) || changed;
    }
  }
}

const isChange = (o: Op) => o.kind !== "same" && o.kind !== "rename" && o.parent === undefined;

/**
 * Lines the human must be able to see (a note, a tour stop, a focus target). `findRegions` widens
 * the nearest region to reach them and never folds them away.
 */
export interface RegionAnchor {
  side: Side;
  lines: LineRange;
}

/** `[s, e]` minus every interval of `keep`, as the pieces left. */
function cut(s: number, e: number, keep: readonly Win[]): Win[] {
  let parts: Win[] = [{ start: s, end: e }];
  for (const k of keep) {
    parts = parts.flatMap((p) => {
      if (k.end < p.start || k.start > p.end) return [p];
      const out: Win[] = [];
      if (k.start > p.start) out.push({ start: p.start, end: k.start - 1 });
      if (k.end < p.end) out.push({ start: k.end + 1, end: p.end });
      return out;
    });
  }
  return parts;
}

function finish(diff: DiffResult, B: Win, A: Win, fold: boolean, context: number, anchors: readonly RegionAnchor[] = []): Region {
  const lines: RegionLines = { deleted: 0, inserted: 0, moved: 0, edited: 0, renamed: 0, shifted: 0 };
  const ops: Array<{ id: string; at: number }> = [];
  const span = (r: LineRange | null) => (r ? r.end - r.start + 1 : 0);
  for (const o of diff.ops) {
    if (!isChange(o)) continue;
    const inside = (o.before !== null && overlaps(o.before, B)) || (o.after !== null && overlaps(o.after, A));
    if (!inside) continue;
    ops.push({ id: o.id, at: o.after?.start ?? o.before?.start ?? 0 });
    switch (o.kind) {
      case "delete":
        if (!o.trivial) lines.deleted += span(o.before);
        break;
      case "insert":
        if (!o.trivial) lines.inserted += span(o.after);
        break;
      case "move":
        lines.moved += span(o.after);
        break;
      case "edit": {
        const n = Math.max(span(o.before), span(o.after));
        lines.edited += n;
        if (o.renameOnly && o.pairs.every((p) => p.shape === undefined)) lines.renamed += n;
        break;
      }
      case "shift":
        lines.shifted += Math.max(span(o.before), span(o.after));
        break;
    }
  }
  ops.sort((x, y) => x.at - y.at);
  const folds: Region["folds"] = [];
  if (fold) {
    for (const o of diff.ops) {
      if (o.kind !== "same" || !overlaps(o.before, B)) continue;
      // Closure guarantees the after side of this part is inside A too.
      const s = Math.max(o.before.start, B.start) + context;
      const e = Math.min(o.before.end, B.end) - context;
      const d = o.after.start - o.before.start;
      // Anchored lines stay visible, with `context` lines around them (in before lines: the run maps 1:1).
      const keep = anchors.map((a) => {
        const shift = a.side === "before" ? 0 : -d;
        return { start: a.lines.start + shift - context, end: a.lines.end + shift + context };
      });
      for (const p of cut(s, e, keep)) {
        if (p.end - p.start + 1 < REGIONS.foldMin) continue;
        folds.push({ before: { start: p.start, end: p.end }, after: { start: p.start + d, end: p.end + d } });
      }
    }
    folds.sort((x, y) => x.before.start - y.before.start);
  }
  return { before: { ...B }, after: { ...A }, ops: ops.map((o) => o.id), lines, folds };
}

/** The whole file as one region. */
export function wholeFileRegion(diff: DiffResult): Region {
  const nB = diff.before.lines;
  const nA = diff.after.lines;
  return finish(diff, { start: 1, end: nB }, { start: 1, end: nA }, false, 0);
}

/**
 * Splits a file's changes into self-contained regions (hunks), each with `context` unchanged lines
 * around it. Regions do not overlap and are ordered by position. Each anchor outside every region
 * widens the nearest one to reach it (the unchanged stretch in between is folded), so it can be
 * shown in place; anchors never create a region of their own. Pure.
 */
export function findRegions(diff: DiffResult, context = REGIONS.context, anchors: readonly RegionAnchor[] = []): Region[] {
  const nB = diff.before.lines;
  const nA = diff.after.lines;
  const us = units(diff);
  let wins: Array<{ B: Win; A: Win }> = [];
  for (const u of us) {
    if (!isChange(u.op)) continue;
    const B: Win = { start: 1, end: 0 };
    const A: Win = { start: 1, end: 0 };
    if (u.op.before) grow(B, u.op.before.start, u.op.before.end, nB);
    if (u.op.after) grow(A, u.op.after.start, u.op.after.end, nA);
    close(us, B, A, nB, nA);
    // Context, then close again: context lines can belong to other ops.
    if (!empty(B)) grow(B, B.start - context, B.end + context, nB);
    if (!empty(A)) grow(A, A.start - context, A.end + context, nA);
    close(us, B, A, nB, nA);
    wins.push({ B, A });
  }
  wins = merge(wins, us, nB, nA);

  const side = (w: { B: Win; A: Win }, s: Side) => (s === "before" ? w.B : w.A);
  const valid = anchors.filter((a) => a.lines.start >= 1 && a.lines.end >= a.lines.start && a.lines.end <= (a.side === "before" ? nB : nA));
  let grew = false;
  for (const a of valid) {
    if (!wins.length) break;
    if (wins.some((w) => overlaps(side(w, a.side), a.lines))) continue;
    // Nearest window on the anchor's side; an empty one is the point between w.start - 1 and w.start.
    let best = wins[0]!;
    let bestGap = Infinity;
    for (const w of wins) {
      const x = side(w, a.side);
      const lo = Math.min(x.start, x.end);
      const hi = Math.max(x.start, x.end);
      const gap = a.lines.end < lo ? lo - a.lines.end : a.lines.start > hi ? a.lines.start - hi : 0;
      if (gap < bestGap) {
        best = w;
        bestGap = gap;
      }
    }
    const x = side(best, a.side);
    const n = a.side === "before" ? nB : nA;
    grow(x, Math.min(a.lines.start - context, x.start), Math.max(a.lines.end + context, x.end), n);
    close(us, best.B, best.A, nB, nA);
    grew = true;
  }
  if (grew) wins = merge(wins, us, nB, nA);

  const key = (w: { B: Win; A: Win }) => (empty(w.A) ? w.B.start : w.A.start);
  wins.sort((x, y) => key(x) - key(y));
  return wins.map((w) => finish(diff, w.B, w.A, true, context, valid));
}

/** Merges windows that overlap or touch on either side until none do. */
function merge(wins: Array<{ B: Win; A: Win }>, us: Unit[], nB: number, nA: number): Array<{ B: Win; A: Win }> {
  const touch = (x: Win, y: Win) => !empty(x) && !empty(y) && x.start <= y.end + 1 && y.start <= x.end + 1;
  for (let merged = true; merged; ) {
    merged = false;
    const out: typeof wins = [];
    for (const w of wins) {
      const into = out.find((o) => touch(o.B, w.B) || touch(o.A, w.A));
      if (!into) {
        out.push(w);
        continue;
      }
      if (!empty(w.B)) grow(into.B, w.B.start, w.B.end, nB);
      if (!empty(w.A)) grow(into.A, w.A.start, w.A.end, nA);
      // Merging two windows can leave a gap of other lines between them: close fills it.
      close(us, into.B, into.A, nB, nA);
      merged = true;
    }
    wins = out;
  }
  return wins;
}

/** Whether a region reads better as a classic diff (see `classicReason`). */
export function prefersClassic(r: Region): boolean {
  return classicReason(r) !== null;
}

/**
 * Why a region reads better as a classic diff, or null when motion helps:
 * - `added-removed`: only whole lines appear or vanish (a new file, a deleted block); nothing
 *   moves or changes in place, so the morph would only fade.
 * - `renamed`: only identifiers are renamed; every line stays put and only words change.
 * - `rewritten`: mostly lines that really vanish and appear.
 */
export function classicReason(r: Region): "added-removed" | "renamed" | "rewritten" | null {
  const { deleted, inserted, moved, edited, renamed, shifted } = r.lines;
  if (moved + edited + shifted === 0) return "added-removed";
  if (deleted + inserted + moved + shifted === 0 && renamed === edited) return "renamed";
  if (deleted < REGIONS.classicMinLines || inserted < REGIONS.classicMinLines) return null;
  return (deleted + inserted) / (deleted + inserted + moved + edited + shifted) >= REGIONS.classicChurn ? "rewritten" : null;
}

/** Text of the row that stands for a fold. */
export const foldLabel = (hidden: number) => `⋯ ${hidden} unchanged lines`;

/** Maps 1-based lines of one window to rows of the folded view; null for hidden lines. */
function rowMap(win: LineRange, folds: LineRange[]) {
  const rows = (line: number): number | null => {
    let r = line - win.start;
    for (const f of folds) {
      if (line > f.end) r -= f.end - f.start;
      else if (line >= f.start) return null;
    }
    return r;
  };
  const foldRow = (k: number) => rows(folds[k]!.start - 1)! + 1;
  const count = len(win) - folds.reduce((n, f) => n + f.end - f.start, 0);
  /** 1-based line shown on each row; 0 for a fold row. */
  const numbers: number[] = [];
  for (let line = win.start, k = 0; line <= win.end; line++) {
    const f = folds[k];
    if (f && line === f.start) {
      numbers.push(0);
      line = f.end;
      k++;
    } else numbers.push(line);
  }
  return { rows, foldRow, count, numbers };
}

/**
 * The part of a whole-file plan that falls inside a region, in region rows (row 0 is the first
 * line of each window; folded runs collapse to one row). `frame()` works on it unchanged, so
 * playback stays a pure function of t.
 */
export function slicePlan(plan: MorphPlan, r: Region): MorphPlan {
  const RB = rowMap(r.before, r.folds.map((f) => f.before));
  const RA = rowMap(r.after, r.folds.map((f) => f.after));
  const inside = (y: number, w: LineRange) => y + 1 >= w.start && y + 1 <= w.end;
  /** Rows for both ends, or null when the item is outside the region or folded away. */
  const place = (x: { lineOnly?: "before" | "after"; y0: number; y1: number }): [number, number] | null => {
    if (x.lineOnly === "before") {
      const y = inside(x.y0, r.before) ? RB.rows(x.y0 + 1) : null;
      return y === null ? null : [y, y + (x.y1 - x.y0)];
    }
    if (x.lineOnly === "after") {
      const y = inside(x.y1, r.after) ? RA.rows(x.y1 + 1) : null;
      return y === null ? null : [y + (x.y0 - x.y1), y];
    }
    if (!inside(x.y0, r.before)) return null;
    const y0 = RB.rows(x.y0 + 1);
    const y1 = RA.rows(x.y1 + 1);
    return y0 === null || y1 === null ? null : [y0, y1];
  };

  const glyphs: PlannedGlyph[] = [];
  for (const g of plan.glyphs) {
    const p = place(g);
    if (p) glyphs.push({ ...g, y0: p[0], y1: p[1] });
  }
  const bands: PlannedBand[] = [];
  for (const b of plan.bands) {
    const p = place(b);
    if (p) bands.push({ ...b, y0: p[0], y1: p[1] });
  }
  r.folds.forEach((f, k) => {
    const y0 = RB.foldRow(k);
    const y1 = RA.foldRow(k);
    const id = `fold-${k}`;
    glyphs.push({ text: foldLabel(f.before.end - f.before.start + 1), token: "comment", role: "keep", moving: false, rename: false, op: id, x0: 0, y0, x1: 0, y1 });
    bands.push({ kind: "fold", op: id, moving: false, y0, h0: 1, y1, h1: 1 });
  });
  return { glyphs, bands, linesBefore: RB.count, linesAfter: RA.count, numbers: { before: RB.numbers, after: RA.numbers } };
}
