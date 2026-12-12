import { describe, expect, test } from "bun:test";
import { diffFile } from "../../src/engine/index.ts";
import { DEFAULT_TIMELINE, frame, planMorph } from "../../src/timeline/index.ts";
import { loadFixtures } from "../helpers/fixtures.ts";
import { mutate } from "../helpers/generate.ts";
import { checkInvariants } from "../helpers/invariants.ts";
import { checkRegions } from "../helpers/regions.ts";
import { renderText, visibleLines } from "../helpers/render.ts";

const fixtures = (await loadFixtures()).filter((f) => f.before.length > 0);

describe("random mutations keep every guarantee", () => {
  for (const f of fixtures) {
    test(f.name, () => {
      for (let seed = 1; seed <= 150; seed++) {
        const after = mutate(f.before, seed * 7919 + f.name.length);
        const r = diffFile(f.before, after, { path: f.path });
        try {
          checkInvariants(f.before, after, r);
          const plan = planMorph(f.before, after, r);
          expect(renderText(frame(plan, 0))).toEqual(visibleLines(f.before, DEFAULT_TIMELINE.tabSize));
          expect(renderText(frame(plan, 1))).toEqual(visibleLines(after, DEFAULT_TIMELINE.tabSize));
          checkRegions(f.before, after, r, plan);
        } catch (e) {
          throw new Error(`${f.name}, seed ${seed}: ${e instanceof Error ? e.message : e}\n--- after ---\n${after}`);
        }
      }
    });
  }
});
