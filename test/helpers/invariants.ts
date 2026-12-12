import { expect } from "bun:test";
import { splitText } from "../../src/engine/index.ts";
import type { DiffResult, LineRange, Op } from "../../src/types/ops.ts";
import { OP_KINDS } from "../../src/types/ops.ts";

const lines = (r: LineRange) => {
  const out: number[] = [];
  for (let i = r.start; i <= r.end; i++) out.push(i);
  return out;
};
const within = (inner: LineRange, outer: LineRange) => inner.start >= outer.start && inner.end <= outer.end;

/** Structural guarantees every DiffResult must meet, whatever the input. */
export function checkInvariants(before: string, after: string, r: DiffResult): void {
  const A = splitText(before).lines;
  const B = splitText(after).lines;
  expect(r.before.lines).toBe(A.length);
  expect(r.after.lines).toBe(B.length);

  const ids = new Set<string>();
  for (const op of r.ops) {
    expect(ids.has(op.id)).toBe(false);
    ids.add(op.id);
  }
  const byId = new Map<string, Op>(r.ops.map((o) => [o.id, o]));

  // Top-level ops partition both sides: every line belongs to exactly one.
  const coverA = new Array<number>(A.length).fill(0);
  const coverB = new Array<number>(B.length).fill(0);
  for (const op of r.ops) {
    if (op.parent !== undefined || op.kind === "rename") continue;
    if (op.before) for (const i of lines(op.before)) coverA[i - 1]!++;
    if (op.after) for (const j of lines(op.after)) coverB[j - 1]!++;
  }
  expect(coverA.every((c) => c === 1)).toBe(true);
  expect(coverB.every((c) => c === 1)).toBe(true);

  for (const op of r.ops) {
    if (op.before) expect(op.before.start <= op.before.end).toBe(true);
    if (op.after) expect(op.after.start <= op.after.end).toBe(true);
    if (op.parent !== undefined) {
      const p = byId.get(op.parent)!;
      expect(p.kind).toBe("move");
      if (op.before) expect(within(op.before, p.before!)).toBe(true);
      if (op.after) expect(within(op.after, p.after!)).toBe(true);
    }
    switch (op.kind) {
      case "same":
        expect(A.slice(op.before.start - 1, op.before.end)).toEqual(B.slice(op.after.start - 1, op.after.end));
        break;
      case "move":
        expect(op.pure).toBe(op.children.length === 0);
        for (const c of op.children) expect(byId.get(c)?.parent).toBe(op.id);
        break;
      case "edit":
        for (const p of op.pairs) {
          for (const t of p.tokens) {
            if ("before" in t) {
              expect(within({ start: t.before.line, end: t.before.line }, p.before)).toBe(true);
              expect(A[t.before.line - 1]!.slice(t.before.col - 1, t.before.col - 1 + t.before.text.length)).toBe(t.before.text);
            }
            if ("after" in t) {
              expect(within({ start: t.after.line, end: t.after.line }, p.after)).toBe(true);
              expect(B[t.after.line - 1]!.slice(t.after.col - 1, t.after.col - 1 + t.after.text.length)).toBe(t.after.text);
            }
            if (t.kind === "keep") expect(t.before.text).toBe(t.after.text);
            if (t.kind === "swap" && t.rename) expect(byId.get(t.rename)?.kind).toBe("rename");
          }
        }
        break;
      case "rename":
        expect(op.sites.length).toBeGreaterThanOrEqual(2);
        break;
    }
  }

  const counts = Object.fromEntries(OP_KINDS.map((k) => [k, r.ops.filter((o) => o.kind === k).length]));
  expect(r.summary.ops).toEqual(counts as typeof r.summary.ops);
}
