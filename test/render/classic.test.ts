import { describe, expect, test } from "bun:test";
import { splitRows, unifiedRows } from "../../src/render/classic.ts";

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
