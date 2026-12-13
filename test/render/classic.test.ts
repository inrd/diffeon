import { describe, expect, test } from "bun:test";
import { foldRows, splitRows, unifiedRows, wrapSegments, wrapSplit, wrapUnified } from "../../src/render/classic.ts";
import { pickSplit, pickUnified } from "../../src/ui/comments.ts";
import { splitRowLines, unifiedRowLines } from "../../src/ui/notes.ts";

describe("classic diff rows", () => {
  const before = ["a", "b", "c", "d"];
  const after = ["a", "B", "c", "d", "e"];
  test("unified rows keep both line numbers", () => {
    expect(unifiedRows(before, after, 10, 20)).toEqual([
      { kind: "same", before: 10, after: 20, text: "a" },
      { kind: "del", before: 11, after: null, text: "b" },
      { kind: "ins", before: null, after: 21, text: "B" },
      { kind: "same", before: 12, after: 22, text: "c" },
      { kind: "same", before: 13, after: 23, text: "d" },
      { kind: "ins", before: null, after: 24, text: "e" },
    ]);
  });
  test("split rows pair deletions with the insertions after them", () => {
    const rows = splitRows(unifiedRows(before, after));
    expect(rows.length).toBe(5);
    expect(rows[1]).toEqual({ left: { kind: "del", line: 2, text: "b" }, right: { kind: "ins", line: 2, text: "B" } });
    expect(rows[4]).toEqual({ left: null, right: { kind: "ins", line: 5, text: "e" } });
  });
  test("empty sides", () => {
    expect(unifiedRows([], ["x"]).map((r) => r.kind)).toEqual(["ins"]);
    expect(unifiedRows(["x"], []).map((r) => r.kind)).toEqual(["del"]);
  });
});

describe("classic folds (SOL-208)", () => {
  const n = (k: number) => Array.from({ length: k }, (_, i) => `line ${i + 1}`);
  // 40 lines, line 2 and line 39 edited: one long unchanged run in between.
  const before = n(40);
  const after = [...before];
  after[1] = "edited 2";
  after[38] = "edited 39";
  const rows = unifiedRows(before, after);
  const shown = (rs: ReturnType<typeof foldRows>) => rs.map((r) => (r.kind === "fold" ? r.text : r.after ?? `-${r.before}`));

  test("a long unchanged run folds, keeping context at each end", () => {
    const f = foldRows(rows, () => false, 3, 4);
    expect(shown(f)).toEqual([1, "-2", 2, 3, 4, 5, "⋯ 30 unchanged lines", 36, 37, 38, "-39", 39, 40]);
  });

  test("kept rows stay visible with context around them, splitting the fold", () => {
    const f = foldRows(rows, (r) => r.after === 20, 3, 4);
    expect(shown(f)).toEqual([1, "-2", 2, 3, 4, 5, "⋯ 11 unchanged lines", 17, 18, 19, 20, 21, 22, 23, "⋯ 12 unchanged lines", 36, 37, 38, "-39", 39, 40]);
  });

  test("short runs and pieces under the minimum stay unfolded", () => {
    expect(foldRows(unifiedRows(n(8), ["x", ...n(8).slice(1)]), () => false, 3, 4).some((r) => r.kind === "fold")).toBe(false);
    expect(foldRows(rows, () => false, 3, 31).some((r) => r.kind === "fold")).toBe(false);
  });

  test("fold rows carry no lines: they can't be picked and show no anchor", () => {
    const f = foldRows(rows, () => false, 3, 4);
    const at = f.findIndex((r) => r.kind === "fold");
    expect(pickUnified(f, at)).toBeNull();
    expect(unifiedRowLines(f)[at]).toEqual({ before: null, after: null });
    const s = splitRows(f);
    const sat = s.findIndex((r) => r.fold !== undefined);
    expect(s[sat]).toEqual({ left: null, right: null, fold: "⋯ 30 unchanged lines" });
    expect(pickSplit(s, sat, false)).toBeNull();
    expect(pickSplit(s, sat, true)).toBeNull();
    expect(splitRowLines(s)[sat]).toEqual({ before: null, after: null });
  });
});

describe("line wrap (SOL-217)", () => {
  const piece = (text: string, segs: ReturnType<typeof wrapSegments>) => segs.map(([a, b]) => text.slice(a, b));
  test("short lines stay whole", () => {
    expect(wrapSegments("abc", 10, 4)).toEqual([[0, 3]]);
    expect(wrapSegments("", 10, 4)).toEqual([[0, 0]]);
  });
  test("breaks after whitespace when it keeps half the piece, else mid-word", () => {
    const text = "const answer = compute(alpha, beta);";
    const segs = wrapSegments(text, 16, 4);
    expect(piece(text, segs).join("")).toBe(text);
    expect(piece(text, segs)).toEqual(["const answer = ", "compute(alpha, ", "beta);"]);
    expect(piece("abcdefghij", wrapSegments("abcdefghij", 4, 4))).toEqual(["abcd", "efgh", "ij"]);
  });
  test("tabs count at their visual width", () => {
    // "\tab" is 4 + 2 columns wide.
    expect(wrapSegments("\tab", 6, 4)).toEqual([[0, 3]]);
    // A tab is whitespace: the line breaks after it.
    expect(wrapSegments("\tab", 5, 4)).toEqual([[0, 1], [1, 3]]);
    expect(wrapSegments("x\tab", 5, 4)).toEqual([[0, 2], [2, 4]]);
  });
  test("every piece fits, and the pieces cover the line in order", () => {
    const text = "x".repeat(7) + " " + "yy ".repeat(20) + "z".repeat(50);
    for (const w of [1, 3, 8, 13, 40]) {
      const segs = wrapSegments(text, w, 4);
      expect(piece(text, segs).join("")).toBe(text);
      for (const [a, b] of segs) {
        expect(b).toBeGreaterThan(a);
        expect(b - a).toBeLessThanOrEqual(w);
      }
    }
  });
  test("unified continuation rows keep the line, so picks and anchors still find it", () => {
    const rows = wrapUnified(unifiedRows(["short", "a long deleted line"], ["short"]), 8, 4);
    expect(rows.map((r) => [r.kind, r.before, r.after, !!r.cont])).toEqual([
      ["same", 1, 1, false],
      ["del", 2, null, false],
      ["del", 2, null, true],
      ["del", 2, null, true],
    ]);
    expect(pickUnified(rows, 3)).toEqual({ side: "before", line: 2 });
    expect(unifiedRowLines(rows)[2]).toEqual({ before: 2, after: null });
  });
  test("split halves take as many rows as the longer side needs", () => {
    const rows = wrapSplit(splitRows(unifiedRows(["old"], ["a much longer new line"])), 8, 4);
    expect(rows.length).toBe(3);
    expect(rows.map((r) => r.left?.seg)).toEqual([[0, 3], [3, 3], [3, 3]]);
    expect(rows.every((r) => r.left?.line === 1 && r.right?.line === 1)).toBe(true);
    expect(pickSplit(rows, 2, false)).toEqual({ side: "before", line: 1 });
    expect(splitRowLines(rows)[2]).toEqual({ before: 1, after: 1 });
  });
  test("folds pass through", () => {
    const fold = { kind: "fold" as const, before: null, after: null, text: "⋯ 30 unchanged lines, and then some more text" };
    expect(wrapUnified([fold], 8, 4)).toEqual([fold]);
    expect(wrapSplit([{ left: null, right: null, fold: fold.text }], 8, 4).length).toBe(1);
  });
});
