import { describe, expect, test } from "bun:test";
import { diffFile } from "../../src/engine/index.ts";
import { splitRows, unifiedRows } from "../../src/render/classic.ts";
import { findRegions } from "../../src/timeline/index.ts";
import type { ReviewComment } from "../../src/types/comments.ts";
import type { Note } from "../../src/types/notes.ts";
import type { FileOps } from "../../src/types/ops.ts";
import { lineLabel, noteFor, opFor, pickMorph, pickSplit, pickUnified, regionSelection, select, sortComments } from "../../src/ui/comments.ts";

describe("comment helpers", () => {
  test("morph rows mean before lines early and after lines late; folds are not lines", () => {
    const numbers = { before: [10, 11, 0, 20], after: [10, 12, 0, 21] };
    expect(pickMorph(numbers, 1, 0)).toEqual({ side: "before", line: 11 });
    expect(pickMorph(numbers, 1, 1)).toEqual({ side: "after", line: 12 });
    expect(pickMorph(numbers, 2, 1)).toBeNull();
    expect(pickMorph(numbers, 9, 0)).toBeNull();
  });

  test("classic rows: deletions are before lines, the rest after lines; split halves pick the side", () => {
    const rows = unifiedRows(["a", "b", "c"], ["a", "B", "c"], 5, 5);
    expect(rows.map((_, i) => pickUnified(rows, i))).toEqual([
      { side: "after", line: 5 },
      { side: "before", line: 6 },
      { side: "after", line: 6 },
      { side: "after", line: 7 },
    ]);
    const split = splitRows(rows);
    expect(pickSplit(split, 1, false)).toEqual({ side: "before", line: 6 });
    expect(pickSplit(split, 1, true)).toEqual({ side: "after", line: 6 });
    expect(pickSplit(splitRows(unifiedRows(["a"], ["a", "x"])), 1, false)).toBeNull();
  });

  test("shift-click extends on the same file and side only", () => {
    const s = select(null, "a.ts", { side: "after", line: 7 }, true);
    expect(s).toEqual({ file: "a.ts", side: "after", lines: { start: 7, end: 7 } });
    expect(select(s, "a.ts", { side: "after", line: 3 }, true).lines).toEqual({ start: 3, end: 7 });
    expect(select(s, "a.ts", { side: "after", line: 3 }, false).lines).toEqual({ start: 3, end: 3 });
    expect(select(s, "a.ts", { side: "before", line: 3 }, true)).toEqual({ file: "a.ts", side: "before", lines: { start: 3, end: 3 } });
    expect(select(s, "b.ts", { side: "after", line: 3 }, true).file).toBe("b.ts");
  });

  test("opFor finds the smallest changed op over the selection; unchanged lines have none", () => {
    const before = "const a = 1;\nconst total = price * count;\nreturn a;\n}\n";
    const after = "const a = 1;\nconst total = price * amount;\nreturn a;\n}\nexport { a };\n";
    const ops: FileOps = { path: "x", status: "modified", ...diffFile(before, after, { path: "x" }) };
    const edit = ops.ops.find((o) => o.after?.start === 2 && o.kind !== "same");
    const insert = ops.ops.find((o) => o.kind === "insert");
    expect(edit?.kind).toBe("edit");
    expect(opFor(ops, { file: "x", side: "after", lines: { start: 2, end: 2 } })).toBe(edit!.id);
    expect(opFor(ops, { file: "x", side: "after", lines: { start: 5, end: 5 } })).toBe(insert!.id);
    expect(opFor(ops, { file: "x", side: "after", lines: { start: 1, end: 1 } })).toBeUndefined();
    expect(opFor(ops, { file: "x", side: "before", lines: { start: 2, end: 2 } })).toBe(edit!.id);
  });

  test("a region is selected on its after side, or before when nothing is left", () => {
    const gone = diffFile("a\nb\n", "", { path: "x" });
    const r = findRegions(gone)[0]!;
    expect(regionSelection("x", r)).toEqual({ file: "x", side: "before", lines: { start: 1, end: 2 } });
    const grew = diffFile("a\n", "a\nb\n", { path: "x" });
    expect(regionSelection("x", findRegions(grew)[0]!)?.side).toBe("after");
  });

  test("labels and ordering", () => {
    expect(lineLabel({ side: "after", lines: { start: 3, end: 3 } })).toBe("after L3");
    expect(lineLabel({ side: "before", lines: { start: 3, end: 9 } })).toBe("before L3–9");
    const c = (file: string, side: "before" | "after", start: number): ReviewComment => ({ file, side, lines: { start, end: start }, body: "." });
    const sorted = sortComments([c("b", "after", 1), c("a", "after", 9), c("a", "before", 20), c("a", "after", 2)], ["a", "b"]);
    expect(sorted.map((x) => `${x.file}:${x.side}:${x.lines.start}`)).toEqual(["a:before:20", "a:after:2", "a:after:9", "b:after:1"]);
  });
});

describe("noteFor (SOL-213)", () => {
  const n = (id: string, file: string, side: "before" | "after", start: number, end: number, outdated = false): Note => ({
    id,
    file,
    side,
    lines: { start, end },
    body: id,
    origin: "sidecar",
    ...(outdated ? { outdated: true as const } : {}),
  });
  const notes = [n("wide", "a.ts", "after", 1, 30), n("narrow", "a.ts", "after", 10, 12), n("old", "a.ts", "before", 10, 12), n("gone", "a.ts", "after", 10, 10, true), n("other", "b.ts", "after", 10, 12)];
  const sel = (side: "before" | "after", start: number, end = start, file = "a.ts") => ({ file, side, lines: { start, end } });

  test("a comment on a note's lines answers the narrowest note there, on its side, live only", () => {
    expect(noteFor(notes, sel("after", 11), null)).toBe("narrow");
    expect(noteFor(notes, sel("after", 20), null)).toBe("wide");
    expect(noteFor(notes, sel("before", 11), null)).toBe("old");
    expect(noteFor(notes, sel("before", 40), null)).toBeUndefined();
  });

  test("the note the tour shows wins when it covers the lines, and answers comments elsewhere in its file", () => {
    expect(noteFor(notes, sel("after", 11), "wide")).toBe("wide");
    // Off the shown note's lines, a note that covers them still comes first.
    expect(noteFor(notes, sel("after", 11), "other")).toBe("narrow");
    expect(noteFor(notes, sel("before", 40), "wide")).toBe("wide");
    expect(noteFor(notes, sel("after", 40, 40, "c.ts"), "wide")).toBeUndefined();
  });
});
