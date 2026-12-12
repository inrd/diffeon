import { describe, expect, test } from "bun:test";
import { carrier, diffFile } from "../../src/engine/index.ts";
import { findRegions } from "../../src/timeline/index.ts";
import type { ReviewComment } from "../../src/types/comments.ts";
import type { Note } from "../../src/types/notes.ts";
import type { FileOps } from "../../src/types/ops.ts";
import { carryComments, checkComments } from "../../src/ui/comments.ts";
import { carryRegion } from "../../src/ui/model.ts";
import { sidebarLists, tourStops } from "../../src/ui/notes.ts";

const ops = (before: string, after: string, path = "x.ts"): FileOps => ({ path, status: "modified", ...diffFile(before, after, { path }) });
const lines = (n: number, tag = "") => Array.from({ length: n }, (_, i) => `const v${i} = ${i}; ${tag}`).join("\n") + "\n";

describe("watch mode in the UI", () => {
  test("draft comments follow their lines; vanished ones are kept, outdated, without op", () => {
    const before = "a1\na2\na3\n";
    const v1 = "a1\nchanged line here\na3\n";
    const v2 = "new top line\na1\nchanged line here\na3\n";
    const carry = carrier([{ path: "x.ts", before, after: v1 }], [{ path: "x.ts", before, after: v2 }]);
    const comments: ReviewComment[] = [
      { file: "x.ts", side: "after", lines: { start: 2, end: 2 }, body: "why?" },
      { file: "y.ts", side: "after", lines: { start: 1, end: 1 }, op: "op-2", body: "gone" },
    ];
    const out = carryComments(comments, carry, [ops(before, v2)]);
    expect(out[0]!.lines).toEqual({ start: 3, end: 3 });
    expect(out[0]!.op).toBe(ops(before, v2).ops.find((o) => o.kind !== "same" && o.after?.start === 3)?.id!);
    expect(out[1]).toEqual({ file: "y.ts", side: "after", lines: { start: 1, end: 1 }, body: "gone", outdated: true });
  });

  test("a restored draft marks comments that no longer fit as outdated", () => {
    const o = ops("a\n", "a\nb\n");
    const ok: ReviewComment = { file: "x.ts", side: "after", lines: { start: 2, end: 2 }, body: "ok" };
    const out = checkComments([ok, { ...ok, lines: { start: 5, end: 5 } }, { ...ok, file: "z.ts" }], [o]);
    expect(out.map((c) => c.outdated ?? false)).toEqual([false, true, true]);
  });

  test("outdated notes leave the tour and are listed apart", () => {
    const notes: Note[] = [
      { id: "a", file: "x.ts", side: "after", lines: { start: 1, end: 1 }, body: "a", origin: "live" },
      { id: "b", file: "x.ts", side: "after", lines: { start: 2, end: 2 }, body: "b", origin: "live", outdated: true },
    ];
    expect(tourStops(notes, [], ["x.ts"])).toEqual([{ kind: "note", note: "a" }]);
    expect(tourStops(notes, [{ kind: "note", note: "b" }, { kind: "note", note: "a" }], ["x.ts"])).toEqual([{ kind: "note", note: "a" }]);
    const l = sidebarLists(notes, [], ["x.ts"]);
    expect(l.stops.map((s) => s.note?.id)).toEqual(["a"]);
    expect(l.outdated.map((n) => n.id)).toEqual(["b"]);
  });

  test("the current region is found again after lines are added above it", () => {
    const base = lines(200);
    const v1 = base.replace("const v150 = 150;", "const v150 = 'changed';");
    const v2 = "// one\n// two\n" + v1.replace("const v20 = 20;", "const v20 = 'also';");
    const r1 = findRegions(ops(base, v1));
    const r2 = findRegions(ops(base, v2));
    expect(r1).toHaveLength(1);
    expect(r2).toHaveLength(3); // the header, v20, v150
    const carry = carrier([{ path: "x.ts", before: base, after: v1 }], [{ path: "x.ts", before: base, after: v2 }]);
    expect(carryRegion("x.ts", r1[0]!, r2, carry)).toBe(2);
  });
});
