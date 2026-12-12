import { expect, test } from "bun:test";
import { diffFile } from "../../src/engine/index.ts";
import { checkInvariants } from "../helpers/invariants.ts";
import { largePair } from "../helpers/generate.ts";

// "Well under 1 s" for a 5,000-line file. Generous enough for a slow CI machine.
const BUDGET_MS = 500;

test("5,000-line file within the time budget", () => {
  const { before, after } = largePair();
  expect(before.split("\n").length).toBeGreaterThan(5000);
  diffFile(before, after, { path: "big.ts" }); // warm up the JIT
  const t0 = performance.now();
  const r = diffFile(before, after, { path: "big.ts" });
  const ms = performance.now() - t0;
  console.error(`perf: 5,000-line diff took ${ms.toFixed(0)} ms`);
  expect(ms).toBeLessThan(BUDGET_MS);

  checkInvariants(before, after, r);
  const rename = r.ops.find((o) => o.kind === "rename" && o.from === "helper");
  expect(rename?.kind === "rename" && rename.to).toBe("combine");
  expect(rename?.kind === "rename" && rename.sites.length).toBeGreaterThan(500);
  expect(r.summary.ops.move).toBeGreaterThanOrEqual(5);
  // Deleted and inserted functions are real deletions and insertions; nothing else is.
  expect(r.summary.changedLines.deleted).toBeLessThanOrEqual(20 * 7);
  expect(r.summary.changedLines.inserted).toBeLessThanOrEqual(20 * 7);
});
