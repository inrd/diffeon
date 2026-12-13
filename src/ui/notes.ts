import type { SplitRow, UnifiedRow } from "../render/classic.ts";
import type { Region } from "../timeline/index.ts";
import type { Side } from "../types/comments.ts";
import type { Claim, Note, TourStep } from "../types/notes.ts";
import type { LineRange } from "../types/ops.ts";

/**
 * Pure helpers for notes, the tour and focus: where an anchor is drawn, which region shows it, the
 * order the tour steps through, and a tiny, safe subset of markdown. No DOM here, so tests can run
 * them.
 */

/** The file lines one canvas row shows, per side (null: that side shows nothing on the row). */
export interface RowLines {
  before: number | null;
  after: number | null;
}

/** Morph rows show the before side until half-way, then the after side; fold rows (0) show nothing. */
export function morphRowLines(numbers: { before: number[]; after: number[] }, t: number): RowLines[] {
  const side: Side = t < 0.5 ? "before" : "after";
  const n = Math.max(numbers.before.length, numbers.after.length);
  return Array.from({ length: n }, (_, i) => {
    const line = numbers[side][i] || null;
    return side === "before" ? { before: line, after: null } : { before: null, after: line };
  });
}

/** Unified rows: an unchanged row shows a line of both sides. */
export function unifiedRowLines(rows: readonly UnifiedRow[]): RowLines[] {
  return rows.map((r) => ({ before: r.before, after: r.after }));
}

/** Split rows: the left half is the before side, the right half the after side. */
export function splitRowLines(rows: readonly SplitRow[]): RowLines[] {
  return rows.map((r) => ({ before: r.left?.line ?? null, after: r.right?.line ?? null }));
}

/** First row that shows a line of `lines` on `side`, or -1. */
export function firstRow(rows: readonly RowLines[], side: Side, lines: LineRange): number {
  return rows.findIndex((r) => {
    const l = r[side];
    return l !== null && l >= lines.start && l <= lines.end;
  });
}

/**
 * The region that shows an anchor: the first that overlaps it on its side, else the nearest one
 * (an anchor on unchanged lines between regions). -1 when the file has no regions.
 */
export function regionFor(regions: readonly Region[], side: Side, lines: LineRange): number {
  let best = -1;
  let bestGap = Infinity;
  for (const [i, r] of regions.entries()) {
    const w = r[side];
    // An empty window (start > end) sits between two lines: treat it as the point w.start.
    const lo = Math.min(w.start, w.end);
    const hi = Math.max(w.start, w.end);
    const gap = lines.end < lo ? lo - lines.end : lines.start > hi ? lines.start - hi : 0;
    if (gap === 0 && w.end >= w.start) return i;
    if (gap < bestGap) {
      best = i;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * What `n` / `p` step through: the agent's tour, or without one every note in reading order
 * (file order, then before side first, then line).
 */
export function tourStops(notes: readonly Note[], tour: readonly TourStep[], fileOrder: readonly string[]): TourStep[] {
  // Outdated notes (watch mode) have no place in the code any more: the tour skips them.
  const outdated = new Set(notes.filter((n) => n.outdated).map((n) => n.id));
  if (tour.length) return tour.filter((s) => s.kind === "op" || !outdated.has(s.note));
  return sortNotes(notes.filter((n) => !n.outdated), fileOrder).map((n) => ({ kind: "note", note: n.id }));
}

/** One numbered entry of the sidebar list: a stop of what `n` / `p` step through. */
export interface StopEntry {
  /** Index in tourStops(), the position `n` / `p` use. */
  at: number;
  step: TourStep;
  /** The note, for a note stop. */
  note?: Note;
}

/**
 * What the sidebar lists, so it matches `n` / `p`: the stops in order, then (only when the agent
 * gave a tour) the notes the tour leaves out, in reading order, then outdated notes (watch mode).
 */
export function sidebarLists(
  notes: readonly Note[],
  tour: readonly TourStep[],
  fileOrder: readonly string[],
): { stops: StopEntry[]; others: Note[]; outdated: Note[] } {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const stops: StopEntry[] = [];
  tourStops(notes, tour, fileOrder).forEach((step, at) => {
    if (step.kind === "op") return stops.push({ at, step });
    const note = byId.get(step.note);
    if (note) stops.push({ at, step, note });
  });
  const inTour = new Set(stops.flatMap((s) => (s.note ? [s.note.id] : [])));
  const others = tour.length ? sortNotes(notes.filter((n) => !n.outdated && !inTour.has(n.id)), fileOrder) : [];
  return { stops, others, outdated: sortNotes(notes.filter((n) => n.outdated), fileOrder) };
}

export function sortNotes(notes: readonly Note[], fileOrder: readonly string[]): Note[] {
  const idx = new Map(fileOrder.map((p, i) => [p, i]));
  return [...notes].sort(
    (a, b) =>
      (idx.get(a.file) ?? 0) - (idx.get(b.file) ?? 0) ||
      (a.side === b.side ? 0 : a.side === "before" ? -1 : 1) ||
      a.lines.start - b.lines.start ||
      a.lines.end - b.lines.end,
  );
}

/**
 * The first stop shown by region `region` of `file` (where showing that stop would take you), or
 * -1. Browsing onto such a region moves the tour there, so `n` continues from what you see.
 */
export function stopInRegion(stops: readonly TourStep[], notes: readonly Note[], file: string, regions: readonly Region[], region: number): number {
  return stops.findIndex((s) => {
    const a = stepAnchor(s, notes);
    return a !== null && a.file === file && regionFor(regions, a.side, a.lines) === region;
  });
}

/** Where a tour step points. Null for a step whose note no longer exists. */
export function stepAnchor(step: TourStep, notes: readonly Note[]): { file: string; side: Side; lines: LineRange; note?: Note } | null {
  if (step.kind === "op") return { file: step.file, side: step.side, lines: step.lines };
  const note = notes.find((n) => n.id === step.note);
  return note ? { file: note.file, side: note.side, lines: note.lines, note } : null;
}

/**
 * Card tops, top to bottom, so cards never overlap: each sits at its wanted top, or just below the
 * card above it. `items` must be sorted by wanted top.
 */
export function stackTops(items: ReadonlyArray<{ top: number; height: number }>, gap: number): number[] {
  const out: number[] = [];
  let floor = -Infinity;
  for (const it of items) {
    const top = Math.max(it.top, floor);
    out.push(top);
    floor = top + it.height + gap;
  }
  return out;
}

export type Inline = { kind: "text" | "code" | "strong" | "em"; text: string };

/**
 * A safe subset of inline markdown: `code`, **strong**, *em* / _em_. Everything else stays literal
 * text (the UI renders it with line breaks kept). Never produces HTML.
 */
export function inlineMarkdown(src: string): Inline[] {
  const out: Inline[] = [];
  const push = (kind: Inline["kind"], text: string) => {
    const last = out.at(-1);
    if (kind === "text" && last?.kind === "text") last.text += text;
    else if (text) out.push({ kind, text });
  };
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\s][^*\n]*?)\*|(?<![\w])_([^_\s][^_\n]*?)_(?![\w])/g;
  let at = 0;
  for (const m of src.matchAll(re)) {
    push("text", src.slice(at, m.index));
    if (m[1] !== undefined) push("code", m[1]);
    else if (m[2] !== undefined) push("strong", m[2]);
    else push("em", m[3] ?? m[4]!);
    at = m.index + m[0].length;
  }
  push("text", src.slice(at));
  return out;
}

export function rangeLabel(side: Side, lines: LineRange): string {
  return `${side} ${lines.start === lines.end ? `L${lines.start}` : `L${lines.start}–${lines.end}`}`;
}

/** "pure move", "rename a → b": a note's claim in words, for its badge. */
export function claimLabel(c: Claim): string {
  switch (c.kind) {
    case "unchanged":
      return "unchanged";
    case "whitespace-only":
      return "whitespace only";
    case "pure-move":
      return "pure move";
    case "rename":
      return c.from !== undefined || c.to !== undefined ? `rename ${c.from ?? "…"} → ${c.to ?? "…"}` : "rename only";
  }
}
