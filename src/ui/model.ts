import { decodeTokens, splitText, type Token } from "../engine/index.ts";
import { foldRows, splitRows, unifiedRows, type SplitRow, type UnifiedRow } from "../render/classic.ts";
import { classicReason, findRegions, planMorph, prefersClassic, REGIONS, slicePlan, wholeFileRegion, type MorphPlan, type Region, type RegionAnchor } from "../timeline/index.ts";
import type { Carry } from "../engine/anchors.ts";
import type { ReviewFile } from "../types/session.ts";

export type View = "morph" | "classic";

/** One file of the review, with its regions. Plans and classic rows are built on first use. */
export class FileModel {
  readonly regions: Region[];
  /** Small files are shown as one whole-file region. */
  readonly whole: boolean;
  readonly beforeLines: string[];
  readonly afterLines: string[];
  /** The syntax tokens the engine compared (see `ReviewFile.tokens`), if any. */
  readonly tokens: { before: Token[][]; after: Token[][] } | undefined;
  private fullPlan: MorphPlan | undefined;
  private readonly cache = new Map<number, { plan?: MorphPlan; unified?: UnifiedRow[]; split?: SplitRow[]; cols?: number }>();
  /** The user's morph/classic choice per region, when it differs from the default. */
  readonly override = new Map<number, View>();

  /** Identifies the anchors the regions were built for (see `anchorKey`). */
  readonly anchorKey: string;

  /** `anchors`: lines that must be shown in place (notes, tour stops, focus); regions widen to reach them. */
  constructor(readonly file: ReviewFile, private readonly anchors: readonly RegionAnchor[] = []) {
    this.anchorKey = anchorKey(anchors);
    const ops = file.ops;
    this.beforeLines = splitText(file.before).lines;
    this.afterLines = splitText(file.after).lines;
    const tb = file.tokens && ops.syntax !== undefined ? decodeTokens(this.beforeLines, file.tokens.before) : undefined;
    const ta = file.tokens && ops.syntax !== undefined ? decodeTokens(this.afterLines, file.tokens.after) : undefined;
    this.tokens = tb && ta ? { before: tb, after: ta } : undefined;
    const changed = ops.ops.some((o) => o.kind !== "same");
    this.whole = changed && Math.max(ops.before.lines, ops.after.lines) <= REGIONS.smallFile;
    this.regions = ops.status === "binary" || !changed ? [] : this.whole ? [wholeFileRegion(ops)] : findRegions(ops, REGIONS.context, anchors);
  }

  /** Tokens of a 1-based line, for highlighting; undefined means tokenize the line. */
  readonly lineTokens = (side: "before" | "after", line: number): Token[] | undefined => this.tokens?.[side][line - 1];

  private entry(i: number) {
    let e = this.cache.get(i);
    if (!e) this.cache.set(i, (e = {}));
    return e;
  }

  plan(i: number): MorphPlan {
    const e = this.entry(i);
    if (!e.plan) {
      this.fullPlan ??= planMorph(this.file.before, this.file.after, this.file.ops, undefined, this.tokens);
      e.plan = slicePlan(this.fullPlan, this.regions[i]!);
    }
    return e.plan;
  }

  /** Widest glyph extent in the region's plan, in columns. */
  cols(i: number): number {
    const e = this.entry(i);
    if (e.cols === undefined) {
      let m = 0;
      for (const g of this.plan(i).glyphs) m = Math.max(m, g.x0 + g.text.length, g.x1 + g.text.length);
      e.cols = m;
    }
    return e.cols;
  }

  unified(i: number): UnifiedRow[] {
    const e = this.entry(i);
    if (!e.unified) {
      const r = this.regions[i]!;
      const rows = unifiedRows(
        this.beforeLines.slice(r.before.start - 1, r.before.end),
        this.afterLines.slice(r.after.start - 1, r.after.end),
        r.before.start,
        r.after.start,
      );
      // Whole-file regions are small enough to show every line, as the morph does.
      const at = (side: "before" | "after", line: number | null) =>
        line !== null && this.anchors.some((a) => a.side === side && line >= a.lines.start && line <= a.lines.end);
      e.unified = this.whole ? rows : foldRows(rows, (row) => at("before", row.before) || at("after", row.after));
    }
    return e.unified;
  }

  split(i: number): SplitRow[] {
    const e = this.entry(i);
    e.split ??= splitRows(this.unified(i));
    return e.split;
  }

  defaultView(i: number): View {
    return prefersClassic(this.regions[i]!) ? "classic" : "morph";
  }

  classicReason(i: number) {
    return classicReason(this.regions[i]!);
  }

  view(i: number): View {
    return this.override.get(i) ?? this.defaultView(i);
  }
}

/** Order-independent identity of a set of anchors. */
export function anchorKey(anchors: readonly RegionAnchor[]): string {
  return [...new Set(anchors.map((a) => `${a.side}:${a.lines.start}-${a.lines.end}`))].sort().join(",");
}

/** A place j/k can step to: a region of a file, or a file with nothing to morph. */
export interface Stop {
  file: number;
  /** -1 for a file without regions (binary, or no content change). */
  region: number;
}

export function stops(files: FileModel[]): Stop[] {
  const out: Stop[] = [];
  files.forEach((f, i) => {
    if (f.regions.length === 0) out.push({ file: i, region: -1 });
    else f.regions.forEach((_, r) => out.push({ file: i, region: r }));
  });
  return out;
}

/** `@@ -12,8 +12,10 @@`, as a classic diff would label the region. */
export function hunkLabel(r: Region): string {
  const side = (w: { start: number; end: number }) => {
    const n = w.end - w.start + 1;
    return n === 0 ? `${w.start - 1},0` : `${w.start},${n}`;
  };
  return `@@ -${side(r.before)} +${side(r.after)} @@`;
}

/**
 * Where region `r` of a file went in the file's new version (watch mode): the region of `next` that
 * holds the lines of `r` once carried (after side, or before side for a region with nothing left
 * after), or -1 when none does.
 */
export function carryRegion(path: string, r: Region, next: readonly Region[], carry: Carry): number {
  const side = r.after.end >= r.after.start ? "after" : "before";
  const lines = r[side].end >= r[side].start ? carry(path, side, r[side]) : null;
  if (!lines) return -1;
  return next.findIndex((n) => n[side].end >= n[side].start && n[side].start <= lines.end && n[side].end >= lines.start);
}
