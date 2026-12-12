import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diffFile } from "../../src/engine/index.ts";
import { splitRows, unifiedRows } from "../../src/render/classic.ts";
import { findRegions, type Region } from "../../src/timeline/index.ts";
import type { Note, TourStep } from "../../src/types/notes.ts";
import {
  firstRow,
  inlineMarkdown,
  morphRowLines,
  rangeLabel,
  regionFor,
  sidebarLists,
  sortNotes,
  splitRowLines,
  stackTops,
  stepAnchor,
  stopInRegion,
  tourStops,
  unifiedRowLines,
} from "../../src/ui/notes.ts";

const note = (id: string, file: string, side: "before" | "after", start: number, end = start): Note => ({ id, file, side, lines: { start, end }, body: id, origin: "sidecar" });

describe("note placement", () => {
  test("morph rows show before lines until half-way, then after lines; folds show nothing", () => {
    const numbers = { before: [10, 11, 0], after: [10, 12, 0, 30] };
    expect(morphRowLines(numbers, 0)).toEqual([
      { before: 10, after: null },
      { before: 11, after: null },
      { before: null, after: null },
      { before: null, after: null },
    ]);
    const late = morphRowLines(numbers, 1);
    expect(firstRow(late, "after", { start: 12, end: 40 })).toBe(1);
    expect(firstRow(late, "before", { start: 10, end: 10 })).toBe(-1);
    expect(firstRow(morphRowLines(numbers, 0), "before", { start: 11, end: 11 })).toBe(1);
  });

  test("unified rows show both sides of an unchanged line; split halves one side each", () => {
    const rows = unifiedRows(["a", "b", "c"], ["a", "B", "c"], 5, 5);
    const u = unifiedRowLines(rows);
    expect(u).toEqual([
      { before: 5, after: 5 },
      { before: 6, after: null },
      { before: null, after: 6 },
      { before: 7, after: 7 },
    ]);
    expect(firstRow(u, "before", { start: 7, end: 7 })).toBe(3);
    expect(firstRow(u, "after", { start: 6, end: 9 })).toBe(2);
    const s = splitRowLines(splitRows(rows));
    expect(firstRow(s, "before", { start: 6, end: 6 })).toBe(1);
    expect(firstRow(s, "after", { start: 6, end: 6 })).toBe(1);
  });

  test("regionFor picks the region showing the lines, else the nearest one", () => {
    const fx = (s: string) => readFileSync(join(import.meta.dir, "..", "fixtures", "pure-move", `${s}.ts`), "utf8");
    const d = diffFile(fx("before"), fx("after"), { path: "m.ts" });
    const regions: Region[] = findRegions(d);
    expect(regions.length).toBeGreaterThan(0);
    const last = regions.length - 1;
    expect(regionFor(regions, "after", { start: 17, end: 17 })).toBe(last);
    expect(regionFor([], "after", { start: 1, end: 1 })).toBe(-1);
    const fake = (b: [number, number], a: [number, number]) => ({ before: { start: b[0], end: b[1] }, after: { start: a[0], end: a[1] } }) as Region;
    const rs = [fake([5, 8], [5, 9]), fake([40, 39], [41, 50])];
    expect(regionFor(rs, "after", { start: 7, end: 7 })).toBe(0);
    expect(regionFor(rs, "after", { start: 30, end: 31 })).toBe(1);
    // An empty before window is a point; it never "contains" a line, but can be nearest.
    expect(regionFor(rs, "before", { start: 40, end: 40 })).toBe(1);
  });

  test("stacked cards keep their row unless the card above would overlap", () => {
    expect(stackTops([{ top: 0, height: 50 }, { top: 20, height: 10 }, { top: 200, height: 10 }], 6)).toEqual([0, 56, 200]);
  });
});

describe("tour", () => {
  const notes = [note("c", "b.ts", "after", 3), note("a", "a.ts", "after", 9), note("b", "a.ts", "before", 20)];
  test("without a tour, every note in reading order: file order, before side first, then line", () => {
    expect(sortNotes(notes, ["a.ts", "b.ts"]).map((n) => n.id)).toEqual(["b", "a", "c"]);
    expect(tourStops(notes, [], ["a.ts", "b.ts"])).toEqual([
      { kind: "note", note: "b" },
      { kind: "note", note: "a" },
      { kind: "note", note: "c" },
    ]);
  });

  test("the agent's tour wins, and its stops resolve to anchors", () => {
    const tour: TourStep[] = [{ kind: "op", file: "a.ts", op: "op-3", side: "after", lines: { start: 4, end: 6 } }, { kind: "note", note: "c" }, { kind: "note", note: "gone" }];
    expect(tourStops(notes, tour, ["a.ts", "b.ts"])).toEqual(tour);
    expect(stepAnchor(tour[0]!, notes)).toEqual({ file: "a.ts", side: "after", lines: { start: 4, end: 6 } });
    expect(stepAnchor(tour[1]!, notes)).toMatchObject({ file: "b.ts", lines: { start: 3, end: 3 }, note: { id: "c" } });
    expect(stepAnchor(tour[2]!, notes)).toBeNull();
  });
});

describe("sidebar lists", () => {
  const notes = [note("c", "b.ts", "after", 3), note("a", "a.ts", "after", 9), note("b", "a.ts", "before", 20)];
  const order = ["a.ts", "b.ts"];
  test("with a tour: its stops numbered in tour order (op stops included), then the notes it leaves out", () => {
    const op: TourStep = { kind: "op", file: "a.ts", op: "op-3", side: "after", lines: { start: 4, end: 6 } };
    const { stops, others } = sidebarLists(notes, [{ kind: "note", note: "c" }, op, { kind: "note", note: "a" }], order);
    expect(stops.map((s) => [s.at, s.note?.id ?? s.step.kind])).toEqual([
      [0, "c"],
      [1, "op"],
      [2, "a"],
    ]);
    expect(others.map((n) => n.id)).toEqual(["b"]);
  });

  test("without a tour: every note is a stop, in reading order, and nothing is left over", () => {
    const { stops, others } = sidebarLists(notes, [], order);
    expect(stops.map((s) => s.note!.id)).toEqual(["b", "a", "c"]);
    expect(stops.map((s) => s.at)).toEqual([0, 1, 2]);
    expect(others).toEqual([]);
  });
});

describe("browsing moves the tour", () => {
  test("stopInRegion: the first stop a region shows, matched by file and side; -1 when none", () => {
    const fake = (b: [number, number], a: [number, number]) => ({ before: { start: b[0], end: b[1] }, after: { start: a[0], end: a[1] } }) as Region;
    const regions = [fake([1, 5], [1, 6]), fake([30, 40], [31, 45])];
    const notes = [note("x", "a.ts", "after", 33), note("y", "a.ts", "before", 3), note("z", "b.ts", "after", 33)];
    const stops: TourStep[] = [
      { kind: "note", note: "z" },
      { kind: "op", file: "a.ts", op: "op-9", side: "after", lines: { start: 40, end: 41 } },
      { kind: "note", note: "x" },
      { kind: "note", note: "y" },
      { kind: "note", note: "gone" },
    ];
    expect(stopInRegion(stops, notes, "a.ts", regions, 1)).toBe(1);
    expect(stopInRegion(stops, notes, "a.ts", regions, 0)).toBe(3);
    expect(stopInRegion(stops, notes, "c.ts", regions, 0)).toBe(-1);
    expect(stopInRegion([], notes, "a.ts", regions, 0)).toBe(-1);
  });
});

describe("inline markdown", () => {
  test("code, strong and em; everything else literal, nothing parsed as HTML", () => {
    expect(inlineMarkdown("Use `a*b` **now**, *maybe* _later_ <b>x</b> snake_case_name")).toEqual([
      { kind: "text", text: "Use " },
      { kind: "code", text: "a*b" },
      { kind: "text", text: " " },
      { kind: "strong", text: "now" },
      { kind: "text", text: ", " },
      { kind: "em", text: "maybe" },
      { kind: "text", text: " " },
      { kind: "em", text: "later" },
      { kind: "text", text: " <b>x</b> snake_case_name" },
    ]);
    expect(inlineMarkdown("")).toEqual([]);
    expect(inlineMarkdown("2 * 3 * 4")).toEqual([{ kind: "text", text: "2 * 3 * 4" }]);
  });

  test("range labels", () => {
    expect(rangeLabel("after", { start: 4, end: 4 })).toBe("after L4");
    expect(rangeLabel("before", { start: 4, end: 6 })).toBe("before L4–6");
  });
});
