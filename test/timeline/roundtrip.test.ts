import { describe, expect, test } from "bun:test";
import { DEFAULT_TIMELINE, frame, planMorph } from "../../src/timeline/index.ts";
import { loadFixtures } from "../helpers/fixtures.ts";
import { largePair } from "../helpers/generate.ts";
import { renderText, visibleLines } from "../helpers/render.ts";
import { diffAs, MODES } from "../helpers/syntax.ts";

const tab = DEFAULT_TIMELINE.tabSize;
const cases = [...(await loadFixtures()), { name: "large", path: "big.ts", ...largePair() }];

describe("t = 0 shows the before text, t = 1 the after text", () => {
  for (const c of cases) for (const mode of MODES) {
    test(`${c.name} (${mode} tokens)`, () => {
      const { diff, tokens } = diffAs(c.before, c.after, c.path, mode);
      const plan = planMorph(c.before, c.after, diff, undefined, tokens);
      expect(renderText(frame(plan, 0))).toEqual(visibleLines(c.before, tab));
      expect(renderText(frame(plan, 1))).toEqual(visibleLines(c.after, tab));
    });
  }
});

describe("frame", () => {
  const c = cases.find((x) => x.name === "poc-sample")!;
  const d = diffAs(c.before, c.after, c.path);
  const plan = planMorph(c.before, c.after, d.diff, undefined, d.tokens);

  test("is pure: same t, same frame", () => {
    expect(frame(plan, 0.37)).toEqual(frame(plan, 0.37));
  });

  test("clamps t and interpolates height", () => {
    expect(frame(plan, -1).height).toBe(plan.linesBefore);
    expect(frame(plan, 2).height).toBe(plan.linesAfter);
  });

  test("moved glyphs swing out mid-travel; opacity stays in [0, 1]", () => {
    const mid = frame(plan, 0.5);
    const moving = plan.glyphs.findIndex((g) => g.moving && g.role === "move");
    expect(moving).toBeGreaterThanOrEqual(0);
    const g = plan.glyphs[moving]!;
    expect(mid.glyphs[moving]!.x).toBeGreaterThan(Math.max(g.x0, g.x1));
    for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      for (const x of frame(plan, t).glyphs) expect(x.opacity >= 0 && x.opacity <= 1).toBe(true);
    }
  });

  test("renames cross-fade: both glyphs carry the rename flag", () => {
    const swaps = plan.glyphs.filter((g) => g.rename);
    expect(swaps.some((g) => g.role === "swapOut")).toBe(true);
    expect(swaps.some((g) => g.role === "swapIn")).toBe(true);
  });
});
