import { expect } from "bun:test";
import type { DiffResult } from "../../src/types/ops.ts";
import { DEFAULT_TIMELINE, findRegions, foldLabel, frame, REGIONS, slicePlan, type MorphPlan, type Region, type RegionAnchor } from "../../src/timeline/index.ts";
import { renderText, visibleLines } from "./render.ts";

const inWin = (w: { start: number; end: number }, line: number) => line >= w.start && line <= w.end;

/**
 * Structural guarantees of findRegions + slicePlan, and the per-region t = 0 / t = 1 round-trip.
 * With `anchors`, also: each one (when the file has changes) is shown, unfolded, by some region.
 */
export function checkRegions(before: string, after: string, diff: DiffResult, plan: MorphPlan, anchors: RegionAnchor[] = []): Region[] {
  const regions = findRegions(diff, REGIONS.context, anchors);
  const tab = DEFAULT_TIMELINE.tabSize;
  const linesB = visibleLines(before, tab);
  const linesA = visibleLines(after, tab);
  const changed = diff.ops.filter((o) => o.parent === undefined && o.kind !== "same" && o.kind !== "rename");
  // Every changed op is in exactly one region.
  for (const o of changed) expect(regions.filter((r) => r.ops.includes(o.id)).length).toBe(1);
  expect(regions.flatMap((r) => r.ops).length).toBe(changed.length);
  if (changed.length === 0) expect(regions).toEqual([]);

  for (let i = 0; i < regions.length; i++) {
    const r = regions[i]!;
    for (const [w, n] of [[r.before, diff.before.lines], [r.after, diff.after.lines]] as const) {
      expect(w.start).toBeGreaterThanOrEqual(1);
      expect(w.end).toBeLessThanOrEqual(n);
      expect(w.end).toBeGreaterThanOrEqual(w.start - 1);
    }
    // Ordered, disjoint on both sides.
    const next = regions[i + 1];
    if (next) {
      if (r.before.end >= r.before.start && next.before.end >= next.before.start) expect(next.before.start).toBeGreaterThan(r.before.end);
      if (r.after.end >= r.after.start && next.after.end >= next.after.start) expect(next.after.start).toBeGreaterThan(r.after.end);
    }
    // Closed: a travelling glyph starts inside the before window iff it ends inside the after window.
    for (const g of plan.glyphs) {
      if (g.lineOnly) continue;
      expect([g.y0, inWin(r.before, g.y0 + 1)]).toEqual([g.y0, inWin(r.after, g.y1 + 1)]);
    }
    // The sliced morph starts on the before window and ends on the after window.
    // Folds: unchanged on both sides, the same length, inside the windows, not overlapping.
    for (const f of r.folds) {
      expect(f.before.end - f.before.start).toBe(f.after.end - f.after.start);
      for (let k = 0; k <= f.before.end - f.before.start; k++) expect(linesB[f.before.start - 1 + k]).toBe(linesA[f.after.start - 1 + k]!);
      expect(inWin(r.before, f.before.start) && inWin(r.before, f.before.end)).toBe(true);
      expect(inWin(r.after, f.after.start) && inWin(r.after, f.after.end)).toBe(true);
    }
    const s = slicePlan(plan, r);
    expect(renderText(frame(s, 0))).toEqual(folded(linesB, r.before, r.folds.map((f) => f.before)));
    expect(renderText(frame(s, 1))).toEqual(folded(linesA, r.after, r.folds.map((f) => f.after)));
    expect(s.numbers!.before.length).toBe(s.linesBefore);
    expect(s.numbers!.after.length).toBe(s.linesAfter);
  }
  if (regions.length) {
    for (const a of anchors) {
      const n = a.side === "before" ? diff.before.lines : diff.after.lines;
      if (a.lines.start < 1 || a.lines.end > n || a.lines.end < a.lines.start) continue;
      for (let line = a.lines.start; line <= a.lines.end; line++) {
        const shown = regions.some((r) => slicePlan(plan, r).numbers![a.side].includes(line));
        expect([a.side, line, shown]).toEqual([a.side, line, true]);
      }
    }
  }
  return regions;
}

/** The window's lines as the region shows them: each fold replaced by its one-row label. */
function folded(lines: string[], w: { start: number; end: number }, folds: Array<{ start: number; end: number }>): string[] {
  const out: string[] = [];
  for (let line = w.start; line <= w.end; line++) {
    const f = folds.find((x) => x.start === line);
    if (f) {
      out.push(foldLabel(f.end - f.start + 1));
      line = f.end;
    } else out.push(lines[line - 1]!);
  }
  return out;
}
