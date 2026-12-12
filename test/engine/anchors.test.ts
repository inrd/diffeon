import { describe, expect, test } from "bun:test";
import { carrier, diffFile, lineMap, opAt, remapRange } from "../../src/engine/index.ts";
import type { FileOps } from "../../src/types/ops.ts";

describe("carrying anchors across versions (watch mode)", () => {
  test("lines follow their text; a range spans its surviving lines; a fully changed one is gone", () => {
    const map = lineMap("a\nb\nc\nd\n", "x\na\nb\nC\nd\n");
    expect(Array.from(map)).toEqual([2, 3, 0, 5]);
    expect(remapRange(map, { start: 1, end: 2 })).toEqual({ start: 2, end: 3 });
    expect(remapRange(map, { start: 2, end: 4 })).toEqual({ start: 3, end: 5 });
    expect(remapRange(map, { start: 3, end: 3 })).toBeNull();
    expect(remapRange(map, { start: 9, end: 12 })).toBeNull();
  });

  test("identical texts map to themselves; CRLF and LF lines are the same lines", () => {
    expect(Array.from(lineMap("a\nb", "a\nb"))).toEqual([1, 2]);
    expect(Array.from(lineMap("a\r\nb\r\n", "a\nb\n"))).toEqual([1, 2]);
  });

  test("carrier works per file and side; a file that left the changeset has no place", () => {
    const carry = carrier(
      [{ path: "a.ts", before: "1\n2\n", after: "1\n2\nnew\n" }, { path: "gone.ts", before: "", after: "x\n" }],
      [{ path: "a.ts", before: "1\n2\n", after: "top\n1\n2\nnew\n" }],
    );
    expect(carry("a.ts", "after", { start: 3, end: 3 })).toEqual({ start: 4, end: 4 });
    expect(carry("a.ts", "before", { start: 1, end: 2 })).toEqual({ start: 1, end: 2 });
    expect(carry("gone.ts", "after", { start: 1, end: 1 })).toBeNull();
  });

  test("opAt is the smallest changed op over the range, unless tied", () => {
    const before = "a\nb\nc\n";
    const after = "a\nB\nc\nd\n";
    const ops: FileOps = { path: "x.txt", status: "modified", ...diffFile(before, after, { path: "x.txt" }) };
    // Short replaced lines are a delete + insert.
    expect(opAt(ops, "after", { start: 2, end: 2 })).toBe(ops.ops.find((o) => o.kind === "insert" && o.after?.start === 2)!.id);
    expect(opAt(ops, "before", { start: 2, end: 2 })).toBe(ops.ops.find((o) => o.kind === "delete")!.id);
    expect(opAt(ops, "after", { start: 2, end: 4 })).toBeUndefined(); // two one-line inserts tie
    expect(opAt(ops, "after", { start: 1, end: 1 })).toBeUndefined();
  });
});
