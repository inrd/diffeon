import { describe, expect, test } from "bun:test";
import { diffFile } from "../../src/engine/index.ts";
import { classicReason, findRegions, frame, planMorph, prefersClassic, slicePlan, wholeFileRegion } from "../../src/timeline/index.ts";
import { loadFixtures } from "../helpers/fixtures.ts";
import { largePair } from "../helpers/generate.ts";
import { checkRegions } from "../helpers/regions.ts";

const cases = [...(await loadFixtures()), { name: "large", path: "big.ts", ...largePair() }];
const setup = (before: string, after: string, path = "x.ts") => {
  const diff = diffFile(before, after, { path });
  return { diff, plan: planMorph(before, after, diff) };
};
const lines = (n: number, tag = "line") => Array.from({ length: n }, (_, k) => `const ${tag}${k} = compute(${k}, "${tag}");`);

describe("regions: each one morphs its before window into its after window", () => {
  for (const c of cases) {
    test(c.name, () => {
      const { diff, plan } = setup(c.before, c.after, c.path);
      checkRegions(c.before, c.after, diff, plan);
    });
  }
});

describe("findRegions", () => {
  test("no changes, no regions", () => {
    const t = lines(10).join("\n");
    expect(findRegions(setup(t, t).diff)).toEqual([]);
  });

  test("far-apart edits are separate regions with context; close ones merge", () => {
    const base = lines(60);
    const far = [...base];
    far[5] = "const changedA = 1;";
    far[50] = "const changedB = 2;";
    const r = findRegions(setup(base.join("\n"), far.join("\n")).diff, 3);
    expect(r.map((x) => [x.before, x.after])).toEqual([
      [{ start: 3, end: 9 }, { start: 3, end: 9 }],
      [{ start: 48, end: 54 }, { start: 48, end: 54 }],
    ]);
    const near = [...base];
    near[5] = "const changedA = 1;";
    near[10] = "const changedB = 2;";
    expect(findRegions(setup(base.join("\n"), near.join("\n")).diff, 3).length).toBe(1);
  });

  test("a move spans everything it travels over", () => {
    const base = lines(40);
    const moved = [...base.slice(0, 5), ...base.slice(8, 35), ...base.slice(5, 8), ...base.slice(35)];
    const { diff, plan } = setup(base.join("\n"), moved.join("\n"));
    expect(diff.ops.some((o) => o.kind === "move")).toBe(true);
    const r = checkRegions(base.join("\n"), moved.join("\n"), diff, plan);
    expect(r.length).toBe(1);
    expect(r[0]!.before.start).toBeLessThanOrEqual(6);
    expect(r[0]!.before.end).toBeGreaterThanOrEqual(35);
    expect(r[0]!.lines.moved).toBeGreaterThan(0);
    // The untouched stretch it travels over is folded, so the travel stays short on screen.
    expect(r[0]!.folds.length).toBe(1);
    const s = slicePlan(plan, r[0]!);
    expect(s.linesBefore).toBeLessThan(r[0]!.before.end - r[0]!.before.start + 1);
    expect(s.numbers!.before).toContain(0);
  });

  test("insert into an empty file: empty before window", () => {
    const { diff } = setup("", lines(5).join("\n"));
    const r = findRegions(diff);
    expect(r.map((x) => [x.before, x.after])).toEqual([[{ start: 1, end: 0 }, { start: 1, end: 5 }]]);
  });

  test("whole-file region slices to the full morph", () => {
    const c = cases.find((x) => x.name === "poc-sample")!;
    const { diff, plan } = setup(c.before, c.after, c.path);
    const s = slicePlan(plan, wholeFileRegion(diff));
    for (const t of [0, 0.3, 0.5, 1]) expect(frame(s, t)).toEqual(frame(plan, t));
  });

  test("sliced frames are pure functions of t", () => {
    const c = cases.find((x) => x.name === "large")!;
    const { diff, plan } = setup(c.before, c.after, c.path);
    const r = findRegions(diff)[1]!;
    expect(frame(slicePlan(plan, r), 0.42)).toEqual(frame(slicePlan(plan, r), 0.42));
  });
});

describe("prefersClassic", () => {
  const regionOf = (name: string) => {
    const c = cases.find((x) => x.name === name)!;
    return wholeFileRegion(setup(c.before, c.after, c.path).diff);
  };
  test("a rewrite reads better as a classic diff", () => {
    const before = lines(8, "old").join("\n");
    const after = ["if (ready) {", "  launch(rocket);", "}", "while (queue.length) drain(queue.pop());", "export default 42;"].join("\n");
    expect(prefersClassic(wholeFileRegion(setup(before, after).diff))).toBe(true);
  });
  test("pure additions and removals (new or deleted file, inserted block) read better as classic", () => {
    for (const n of ["empty-to-content", "content-to-empty"]) expect([n, classicReason(regionOf(n))]).toEqual([n, "added-removed"]);
    const base = lines(30);
    const inserted = [...base.slice(0, 15), ...lines(4, "added"), ...base.slice(15)];
    const r = findRegions(setup(base.join("\n"), inserted.join("\n")).diff);
    expect(r.map(classicReason)).toEqual(["added-removed"]);
  });
  test("moves, renames and indentation stay as motion", () => {
    for (const n of ["pure-move", "rename-many", "whitespace-indent", "move-edit"]) expect([n, prefersClassic(regionOf(n))]).toEqual([n, false]);
  });
});
