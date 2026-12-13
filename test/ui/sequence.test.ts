import { describe, expect, test } from "bun:test";
import type { Region } from "../../src/timeline/index.ts";
import type { Note, TourStep } from "../../src/types/notes.ts";
import type { UncoveredRegion } from "../../src/ui/notes.ts";
import { placeOf, sequence, stepAt, stepKey, stepLabel, type SequenceFile } from "../../src/ui/sequence.ts";

const region = (b: [number, number], a: [number, number]) => ({ before: { start: b[0], end: b[1] }, after: { start: a[0], end: a[1] } }) as Region;
const note = (id: string, file: string, start: number, outdated = false): Note => ({ id, file, side: "after", lines: { start, end: start }, body: id, origin: "sidecar", ...(outdated ? { outdated: true } : {}) });

const files: SequenceFile[] = [
  { path: "a.ts", regions: [region([1, 5], [1, 6]), region([30, 40], [31, 45])] },
  { path: "logo.png", regions: [] },
  { path: "b.ts", regions: [region([10, 12], [10, 14])] },
];
const uncovered: UncoveredRegion[] = [{ file: "a.ts", region: 0, ops: [{ id: "op-2", kind: "edit", side: "after", lines: { start: 3, end: 4 } }] }];

describe("the one sequence (SOL-219)", () => {
  test("without a tour: every region in file order, files with nothing to morph in their place", () => {
    const seq = sequence(files, [note("x", "a.ts", 33)], [], uncovered);
    expect(seq.map(stepKey)).toEqual(["region:a.ts:0", "region:a.ts:1", "region:logo.png:-1", "region:b.ts:0"]);
    expect(stepLabel(seq[0])).toBe("Change");
  });

  test("with a tour: its stops, then the regions it leaves out, then unnoted files with nothing to morph", () => {
    const notes = [note("x", "a.ts", 33), note("gone", "b.ts", 11, true)];
    const op: TourStep = { kind: "op", file: "b.ts", op: "op-1", side: "after", lines: { start: 11, end: 11 } };
    const seq = sequence(files, notes, [{ kind: "note", note: "x" }, { kind: "note", note: "gone" }, { kind: "note", note: "missing" }, op], uncovered);
    expect(seq.map(stepKey)).toEqual(["note:x", "op:b.ts:op-1", "uncovered:a.ts:0", "region:logo.png:-1"]);
    expect(seq.map(stepLabel)).toEqual(["Tour", "Tour", "Not covered", "Change"]);
  });

  test("a tour that resolves to nothing falls back to the regions", () => {
    expect(sequence(files, [], [{ kind: "note", note: "missing" }], uncovered)[0]!.kind).toBe("region");
  });

  test("each step has a place: region and lines to mark", () => {
    const notes = [note("x", "a.ts", 33)];
    const seq = sequence(files, notes, [{ kind: "note", note: "x" }], uncovered);
    expect(placeOf(seq[0]!, files, notes)).toEqual({ file: "a.ts", region: 1, anchor: { side: "after", lines: { start: 33, end: 33 } }, note: "x" });
    expect(placeOf(seq[1]!, files, notes)).toEqual({ file: "a.ts", region: 0, anchor: { side: "after", lines: { start: 3, end: 4 } } });
    expect(placeOf({ kind: "region", file: "logo.png", region: -1 }, files, notes)).toEqual({ file: "logo.png", region: -1 });
  });

  test("browsing to a region finds the first step that shows it, or -1", () => {
    const notes = [note("x", "a.ts", 33), note("y", "a.ts", 35)];
    const seq = sequence(files, notes, [{ kind: "note", note: "y" }, { kind: "note", note: "x" }], uncovered);
    expect(stepAt(seq, files, notes, "a.ts", 1)).toBe(0);
    expect(stepAt(seq, files, notes, "a.ts", 0)).toBe(2);
    expect(stepAt(seq, files, notes, "b.ts", 0)).toBe(-1);
  });
});
