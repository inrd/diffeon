import { splitText } from "../engine/index.ts";
import { splitRows, unifiedRows, type SplitRow, type UnifiedRow } from "../render/classic.ts";
import { classicReason, findRegions, planMorph, prefersClassic, REGIONS, slicePlan, wholeFileRegion, type MorphPlan, type Region } from "../timeline/index.ts";
import type { ReviewFile } from "../types/session.ts";

export type View = "morph" | "classic";

/** One file of the review, with its regions. Plans and classic rows are built on first use. */
export class FileModel {
  readonly regions: Region[];
  /** Small files are shown as one whole-file region. */
  readonly whole: boolean;
  readonly beforeLines: string[];
  readonly afterLines: string[];
  private fullPlan: MorphPlan | undefined;
  private readonly cache = new Map<number, { plan?: MorphPlan; unified?: UnifiedRow[]; split?: SplitRow[]; cols?: number }>();
  /** The user's morph/classic choice per region, when it differs from the default. */
  readonly override = new Map<number, View>();

  constructor(readonly file: ReviewFile) {
    const ops = file.ops;
    this.beforeLines = splitText(file.before).lines;
    this.afterLines = splitText(file.after).lines;
    const changed = ops.ops.some((o) => o.kind !== "same");
    this.whole = changed && Math.max(ops.before.lines, ops.after.lines) <= REGIONS.smallFile;
    this.regions = ops.status === "binary" || !changed ? [] : this.whole ? [wholeFileRegion(ops)] : findRegions(ops);
  }

  private entry(i: number) {
    let e = this.cache.get(i);
    if (!e) this.cache.set(i, (e = {}));
    return e;
  }

  plan(i: number): MorphPlan {
    const e = this.entry(i);
    if (!e.plan) {
      this.fullPlan ??= planMorph(this.file.before, this.file.after, this.file.ops);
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
      e.unified = unifiedRows(
        this.beforeLines.slice(r.before.start - 1, r.before.end),
        this.afterLines.slice(r.after.start - 1, r.after.end),
        r.before.start,
        r.after.start,
      );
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
