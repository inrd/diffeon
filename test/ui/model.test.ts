import { describe, expect, test } from "bun:test";
import { diffFile } from "../../src/engine/index.ts";
import type { ReviewFile } from "../../src/types/session.ts";
import { FileModel } from "../../src/ui/model.ts";

describe("FileModel classic rows", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, k) => `const line${k} = compute(${k}, "line");`);
  const before = lines(200);
  const after = [...before];
  after[20] = "const changedA = 1;";
  const file = (b: string[], a: string[]): ReviewFile => {
    const ops = { path: "a.ts", status: "modified" as const, ...diffFile(b.join("\n"), a.join("\n"), { path: "a.ts" }) };
    return { ops, before: b.join("\n"), after: a.join("\n") };
  };

  test("a region widened to reach a note folds the stretch in between, not the note (SOL-208)", () => {
    const m = new FileModel(file(before, after), [{ side: "after", lines: { start: 80, end: 81 } }]);
    expect(m.regions.length).toBe(1);
    const rows = m.unified(0);
    expect(rows.filter((r) => r.kind === "fold").map((r) => r.text)).toEqual(["⋯ 52 unchanged lines"]);
    for (const l of [77, 78, 79, 80, 81, 82, 83, 84]) expect(rows.some((r) => r.after === l)).toBe(true);
    expect(rows.length).toBeLessThan(m.regions[0]!.after.end - m.regions[0]!.after.start + 1);
    expect(m.split(0).some((r) => r.fold === "⋯ 52 unchanged lines")).toBe(true);
  });

  test("small files are shown whole, unfolded", () => {
    const b = lines(60);
    const a = [...b];
    a[2] = "const x = 1;";
    a[57] = "const y = 2;";
    const m = new FileModel(file(b, a));
    expect(m.whole).toBe(true);
    expect(m.unified(0).some((r) => r.kind === "fold")).toBe(false);
  });
});
