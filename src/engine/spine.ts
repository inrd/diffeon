import type { Group } from "./pair.ts";

/** How much each kind of group is worth keeping in place. Identical lines anchor hardest. */
export function groupWeight(g: Group): number {
  if (g.trivial) return 0.5;
  return g.tokenEqual ? 2 : 1;
}

/**
 * Weighted longest increasing subsequence over groups sorted by a0: the set of groups that stayed
 * in order. Everything else moved. O(n log n) with a Fenwick tree of prefix maxima over after-lines.
 */
export function spine(groups: Group[], nB: number): Set<Group> {
  const n = groups.length;
  const best = new Float64Array(n);
  const prev = new Int32Array(n).fill(-1);
  const treeW = new Float64Array(nB + 1);
  const treeI = new Int32Array(nB + 1).fill(-1);

  const query = (pos: number): number => {
    // Max over after-ends <= pos (1-based Fenwick position); returns group index or -1.
    let w = 0;
    let idx = -1;
    for (let p = pos; p > 0; p -= p & -p) {
      if (treeI[p]! >= 0 && (treeW[p]! > w || (treeW[p]! === w && idx >= 0 && treeI[p]! < idx))) {
        w = treeW[p]!;
        idx = treeI[p]!;
      }
    }
    return idx;
  };
  const update = (pos: number, k: number): void => {
    for (let p = pos; p <= nB; p += p & -p) {
      if (treeI[p]! < 0 || best[k]! > treeW[p]!) {
        treeW[p] = best[k]!;
        treeI[p] = k;
      }
    }
  };

  let top = -1;
  for (let k = 0; k < n; k++) {
    const g = groups[k]!;
    const q = query(g.b0); // groups whose last after-line index (b1 - 1) < b0, i.e. position <= b0
    best[k] = groupWeight(g) + (q >= 0 ? best[q]! : 0);
    prev[k] = q;
    update(g.b1, k);
    if (top < 0 || best[k]! > best[top]!) top = k;
  }
  const keep = new Set<Group>();
  for (let k = top; k >= 0; k = prev[k]!) keep.add(groups[k]!);
  return keep;
}
