import type { Line, LineContext } from "./lines.ts";
import { mergeSorted } from "./lines.ts";
import { myers } from "./myers.ts";

/** Tunables for line pairing. Exported so tests and future callers can see the thresholds. */
export const PAIRING = {
  /** Minimum weighted Dice similarity to pair two lines inside one changed region. */
  regionSimilarity: 0.5,
  /** Minimum similarity to pair a line with the next line of an already-paired neighbour. */
  neighbourSimilarity: 0.5,
  /** Minimum similarity to pair leftover lines across regions (a moved and edited line). */
  globalSimilarity: 0.6,
  /** A split or merge needs this similarity against the joined lines... */
  splitSimilarity: 0.8,
  /** ...and must beat pairing with either part alone by this margin. */
  splitMargin: 0.1,
  /** Penalty per unit of relative position difference, to break ties in repetitive code. */
  positionPenalty: 0.1,
  /** Regions larger than this (|A| x |B|) only compare lines within a diagonal band. */
  fullRegionLimit: 40_000,
  bandHalfWidth: 100,
  /** Cross-region pairing is skipped beyond this many comparisons. */
  globalLimit: 250_000,
} as const;

/** A run of before lines [a0, a1) paired with a run of after lines [b0, b1). 1:1, 1:n or n:1. */
export interface Group {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
  /** Same tokens (whitespace may differ). */
  tokenEqual: boolean;
  /** Byte-identical text, 1:1. */
  exact: boolean;
  /** Every line on both sides is trivial. */
  trivial: boolean;
}

export class Pairing {
  readonly groups: Array<Group | null> = [];
  readonly mapA: Int32Array;
  readonly mapB: Int32Array;

  constructor(
    readonly A: Line[],
    readonly B: Line[],
  ) {
    this.mapA = new Int32Array(A.length).fill(-1);
    this.mapB = new Int32Array(B.length).fill(-1);
  }

  freeA(a0: number, a1: number): boolean {
    for (let i = a0; i < a1; i++) if (this.mapA[i] !== -1) return false;
    return true;
  }

  freeB(b0: number, b1: number): boolean {
    for (let j = b0; j < b1; j++) if (this.mapB[j] !== -1) return false;
    return true;
  }

  add(a0: number, a1: number, b0: number, b1: number): number {
    const { A, B } = this;
    let ka = "";
    let kb = "";
    let trivial = true;
    for (let i = a0; i < a1; i++) {
      ka += A[i]!.tokens.map((t) => t.text).join("\u0001") + "\u0001";
      if (!A[i]!.trivial) trivial = false;
    }
    for (let j = b0; j < b1; j++) {
      kb += B[j]!.tokens.map((t) => t.text).join("\u0001") + "\u0001";
      if (!B[j]!.trivial) trivial = false;
    }
    const exact = a1 - a0 === 1 && b1 - b0 === 1 && A[a0]!.text === B[b0]!.text;
    const idx = this.groups.length;
    this.groups.push({ a0, a1, b0, b1, tokenEqual: ka === kb, exact, trivial });
    for (let i = a0; i < a1; i++) this.mapA[i] = idx;
    for (let j = b0; j < b1; j++) this.mapB[j] = idx;
    return idx;
  }

  remove(idx: number): void {
    const g = this.groups[idx];
    if (!g) return;
    for (let i = g.a0; i < g.a1; i++) this.mapA[i] = -1;
    for (let j = g.b0; j < g.b1; j++) this.mapB[j] = -1;
    this.groups[idx] = null;
  }

  /** Live groups sorted by their position on the before side. */
  live(): Group[] {
    return this.groups.filter((g): g is Group => g !== null).sort((x, y) => x.a0 - y.a0);
  }
}

interface Candidate {
  score: number;
  dist: number;
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

/** Pairs before lines with after lines. See CLAUDE.md "Engine" for the steps. */
export function pairLines(ctx: LineContext, A: Line[], B: Line[]): Pairing {
  const P = new Pairing(A, B);
  const ia = indicesWhere(A, (l) => !l.trivial);
  const ib = indicesWhere(B, (l) => !l.trivial);

  // 1. In-order anchors: a real line diff over non-trivial lines, compared by token sequence.
  const anchors: Array<[number, number]> = [];
  for (const [x, y] of myers(ia.map((i) => A[i]!.key), ib.map((j) => B[j]!.key))) {
    const i = ia[x]!;
    const j = ib[y]!;
    P.add(i, i + 1, j, j + 1);
    anchors.push([i, j]);
  }

  // 2. Exact matches out of order (moves): hash lookup across the whole file.
  pairExactMoves(P, ia, ib, anchors);

  // 3. Similar lines (edits, splits, merges) inside each changed region between anchors.
  for (const r of regions(anchors, A.length, B.length)) pairRegion(ctx, P, r);

  // 4. Grow pairings along neighbours: the line after a paired line often pairs with the line
  //    after its partner, even across regions (a moved block with an edit inside).
  growNeighbours(ctx, P);

  // 5. Leftovers across regions (a lone moved-and-edited line).
  pairGlobal(ctx, P, ia, ib);

  // 6. Trivial lines follow their neighbouring block, then pair in order.
  pairTrivial(P, anchors);
  return P;
}

function indicesWhere<T>(xs: T[], f: (x: T) => boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) if (f(xs[i]!)) out.push(i);
  return out;
}

function pairExactMoves(P: Pairing, ia: number[], ib: number[], anchors: Array<[number, number]>): void {
  const { A, B } = P;
  const byKey = new Map<number, number[]>();
  for (const j of ib) {
    if (P.mapB[j] !== -1) continue;
    const list = byKey.get(B[j]!.key);
    if (list) list.push(j);
    else byKey.set(B[j]!.key, [j]);
  }
  if (byKey.size === 0) return;
  const anchorA = anchors.map((p) => p[0]);
  // Expected after-index for a before line: same offset from the closest anchor above it.
  const expected = (i: number): number => {
    let lo = 0;
    let hi = anchorA.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (anchorA[mid]! < i) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return i;
    const [ai, bj] = anchors[lo - 1]!;
    return bj + (i - ai);
  };
  const nextNonTrivialB = (j: number): number => {
    while (j < B.length && B[j]!.trivial) j++;
    return j;
  };

  let prevNonTrivial = -1;
  for (const i of ia) {
    const prev = prevNonTrivial;
    prevNonTrivial = i;
    if (P.mapA[i] !== -1) continue;
    const list = byKey.get(A[i]!.key);
    if (!list) continue;
    let pick = -1;
    // Continue a block: the previous before line's partner is followed by a matching line.
    if (prev >= 0 && P.mapA[prev] !== -1) {
      const g = P.groups[P.mapA[prev]!]!;
      const next = nextNonTrivialB(g.b1);
      if (next < B.length && P.mapB[next] === -1 && B[next]!.key === A[i]!.key) pick = next;
    }
    if (pick < 0) {
      const e = expected(i);
      let best = Infinity;
      for (const j of list) {
        if (P.mapB[j] !== -1) continue;
        const d = Math.abs(j - e);
        if (d < best) {
          best = d;
          pick = j;
        }
      }
    }
    if (pick >= 0) P.add(i, i + 1, pick, pick + 1);
  }
}

interface Region {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

function regions(anchors: Array<[number, number]>, nA: number, nB: number): Region[] {
  const out: Region[] = [];
  let pa = -1;
  let pb = -1;
  for (const [i, j] of [...anchors, [nA, nB] as [number, number]]) {
    if (i - pa > 1 && j - pb > 1) out.push({ a0: pa + 1, a1: i, b0: pb + 1, b1: j });
    pa = i;
    pb = j;
  }
  return out;
}

function pairRegion(ctx: LineContext, P: Pairing, r: Region): void {
  const { A, B } = P;
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = r.a0; i < r.a1; i++) if (!A[i]!.trivial && P.mapA[i] === -1) ra.push(i);
  for (let j = r.b0; j < r.b1; j++) if (!B[j]!.trivial && P.mapB[j] === -1) rb.push(j);
  if (!ra.length || !rb.length) return;

  const lenA = r.a1 - r.a0;
  const lenB = r.b1 - r.b0;
  const band = ra.length * rb.length > PAIRING.fullRegionLimit;
  const cands: Candidate[] = [];
  const push = (score: number, a0: number, a1: number, b0: number, b1: number) => {
    const dist = Math.abs((a0 - r.a0 + 0.5) / lenA - (b0 - r.b0 + 0.5) / lenB);
    cands.push({ score: score - PAIRING.positionPenalty * dist, dist, a0, a1, b0, b1 });
  };

  for (let p = 0; p < ra.length; p++) {
    const i = ra[p]!;
    const la = A[i]!;
    let q0 = 0;
    let q1 = rb.length;
    if (band) {
      const centre = Math.floor(((p + 0.5) / ra.length) * rb.length);
      q0 = Math.max(0, centre - PAIRING.bandHalfWidth);
      q1 = Math.min(rb.length, centre + PAIRING.bandHalfWidth);
    }
    for (let q = q0; q < q1; q++) {
      const j = rb[q]!;
      const lb = B[j]!;
      const s = ctx.dice(la.sorted, la.weight, lb.sorted, lb.weight);
      if (s >= PAIRING.regionSimilarity) push(s, i, i + 1, j, j + 1);
      if (s < 0.2) continue;
      // Split: line i became lines j and j+1.
      if (j + 1 < r.b1 && P.mapB[j + 1] === -1) {
        const lc = B[j + 1]!;
        const joined = ctx.dice(la.sorted, la.weight, mergeSorted(lb.sorted, lc.sorted), lb.weight + lc.weight);
        const alone = Math.max(s, ctx.dice(la.sorted, la.weight, lc.sorted, lc.weight));
        if (joined >= PAIRING.splitSimilarity && joined >= alone + PAIRING.splitMargin) push(joined, i, i + 1, j, j + 2);
      }
      // Merge: lines i and i+1 became line j.
      if (i + 1 < r.a1 && P.mapA[i + 1] === -1) {
        const lc = A[i + 1]!;
        const joined = ctx.dice(mergeSorted(la.sorted, lc.sorted), la.weight + lc.weight, lb.sorted, lb.weight);
        const alone = Math.max(s, ctx.dice(lc.sorted, lc.weight, lb.sorted, lb.weight));
        if (joined >= PAIRING.splitSimilarity && joined >= alone + PAIRING.splitMargin) push(joined, i, i + 2, j, j + 1);
      }
    }
  }
  takeGreedy(P, cands);
}

function takeGreedy(P: Pairing, cands: Candidate[]): void {
  cands.sort((x, y) => y.score - x.score || x.dist - y.dist || x.a0 - y.a0 || x.b0 - y.b0);
  for (const c of cands) if (P.freeA(c.a0, c.a1) && P.freeB(c.b0, c.b1)) P.add(c.a0, c.a1, c.b0, c.b1);
}

function growNeighbours(ctx: LineContext, P: Pairing): void {
  const { A, B } = P;
  const similar = (i: number, j: number) =>
    ctx.dice(A[i]!.sorted, A[i]!.weight, B[j]!.sorted, B[j]!.weight) >= PAIRING.neighbourSimilarity;
  const step = (lines: Line[], from: number, dir: 1 | -1) => {
    let k = from;
    while (k >= 0 && k < lines.length && lines[k]!.trivial) k += dir;
    return k;
  };
  const work = P.live();
  while (work.length) {
    const g = work.pop()!;
    for (const dir of [1, -1] as const) {
      const i = step(A, dir > 0 ? g.a1 : g.a0 - 1, dir);
      const j = step(B, dir > 0 ? g.b1 : g.b0 - 1, dir);
      if (i < 0 || j < 0 || i >= A.length || j >= B.length) continue;
      if (P.mapA[i] !== -1 || P.mapB[j] !== -1 || !similar(i, j)) continue;
      work.push(P.groups[P.add(i, i + 1, j, j + 1)]!);
    }
  }
}

function pairGlobal(ctx: LineContext, P: Pairing, ia: number[], ib: number[]): void {
  const ra = ia.filter((i) => P.mapA[i] === -1);
  const rb = ib.filter((j) => P.mapB[j] === -1);
  if (!ra.length || !rb.length || ra.length * rb.length > PAIRING.globalLimit) return;
  const { A, B } = P;
  const cands: Candidate[] = [];
  for (const i of ra) {
    for (const j of rb) {
      const s = ctx.dice(A[i]!.sorted, A[i]!.weight, B[j]!.sorted, B[j]!.weight);
      if (s < PAIRING.globalSimilarity) continue;
      const dist = Math.abs(i / A.length - j / B.length);
      cands.push({ score: s - PAIRING.positionPenalty * dist, dist, a0: i, a1: i + 1, b0: j, b1: j + 1 });
    }
  }
  takeGreedy(P, cands);
}

function pairTrivial(P: Pairing, anchors: Array<[number, number]>): void {
  const { A, B } = P;
  const same = (i: number, j: number) => A[i]!.text.trim() === B[j]!.text.trim();
  pairClosers(P, same);
  for (let i = 0; i < A.length; i++) {
    if (!A[i]!.trivial || P.mapA[i] !== -1) continue;
    for (const dir of [-1, 1] as const) {
      let p = i + dir;
      while (p >= 0 && p < A.length && (A[p]!.trivial || P.mapA[p] === -1)) p += dir;
      if (p < 0 || p >= A.length) continue;
      const g = P.groups[P.mapA[p]!]!;
      const j = (dir < 0 ? g.b1 - 1 : g.b0) + (i - p);
      if (j >= 0 && j < B.length && B[j]!.trivial && P.mapB[j] === -1 && same(i, j)) {
        P.add(i, i + 1, j, j + 1);
        break;
      }
    }
  }
  // An opener on a trivial line (`{` alone) may only have paired just now: its closer follows.
  pairClosers(P, same);
  // Leftover trivial lines pair in order, but only within the same anchor region, so a blank
  // line never jumps across unrelated code.
  const keys = new Map<string, number>();
  const key = (s: string) => {
    const t = s.trim();
    let k = keys.get(t);
    if (k === undefined) keys.set(t, (k = keys.size));
    return k;
  };
  for (const r of regions(anchors, A.length, B.length)) {
    const ra: number[] = [];
    const rb: number[] = [];
    for (let i = r.a0; i < r.a1; i++) if (A[i]!.trivial && P.mapA[i] === -1) ra.push(i);
    for (let j = r.b0; j < r.b1; j++) if (B[j]!.trivial && P.mapB[j] === -1) rb.push(j);
    if (!ra.length || !rb.length) continue;
    for (const [x, y] of myers(ra.map((i) => key(A[i]!.text)), rb.map((j) => key(B[j]!.text)))) {
      P.add(ra[x]!, ra[x]! + 1, rb[y]!, rb[y]! + 1);
    }
  }
}

/**
 * Structure (from a syntax tree): a trivial line that closes a block (`}`, `});`) pairs with the
 * line that closes the same block on the other side, found through the pairing of the lines that
 * open it. Keeps a moved function's closing brace with the function.
 */
function pairClosers(P: Pairing, same: (i: number, j: number) => boolean): void {
  const { A, B } = P;
  const closersB = new Map<number, number[]>();
  for (let j = 0; j < B.length; j++) {
    const o = B[j]!.closes;
    if (o < 0 || !B[j]!.trivial || P.mapB[j] !== -1) continue;
    const list = closersB.get(o);
    if (list) list.push(j);
    else closersB.set(o, [j]);
  }
  if (closersB.size === 0) return;
  for (let i = 0; i < A.length; i++) {
    const o = A[i]!.closes;
    if (o < 0 || !A[i]!.trivial || P.mapA[i] !== -1 || P.mapA[o] === -1) continue;
    const g = P.groups[P.mapA[o]!]!;
    // The opener's partner lines, last first: in a split, the bracket ends up on the last part.
    search: for (let k = g.b1 - 1; k >= g.b0; k--) {
      for (const j of closersB.get(k) ?? []) {
        if (P.mapB[j] === -1 && same(i, j)) {
          P.add(i, i + 1, j, j + 1);
          break search;
        }
      }
    }
  }
}
