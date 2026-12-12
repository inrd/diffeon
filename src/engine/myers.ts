/**
 * Myers' O(ND) difference algorithm, linear-space variant (middle snake, divide and conquer).
 * Returns the matched index pairs [i, j] of a longest common subsequence, in increasing order.
 */
export function myers(a: ArrayLike<number>, b: ArrayLike<number>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = a.length;
  const m = b.length;
  const size = 2 * (n + m) + 2;
  const vf = new Int32Array(size);
  const vb = new Int32Array(size);
  recurse(a, b, 0, n, 0, m, vf, vb, out);
  return out;
}

function recurse(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  vf: Int32Array,
  vb: Int32Array,
  out: Array<[number, number]>,
): void {
  // Common prefix.
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++]);
  // Common suffix (pushed after the middle part, so collect first).
  let s = 0;
  while (a0 < a1 - s && b0 < b1 - s && a[a1 - 1 - s] === b[b1 - 1 - s]) s++;
  const suffixA = a1 - s;
  const suffixB = b1 - s;
  a1 = suffixA;
  b1 = suffixB;

  if (a0 < a1 && b0 < b1) {
    const [x, y, u, v] = middleSnake(a, b, a0, a1, b0, b1, vf, vb);
    // The middle snake always makes progress once prefix and suffix are trimmed; guard anyway.
    if (!(x === a0 && y === b0 && u === a1 && v === b1)) {
      recurse(a, b, a0, x, b0, y, vf, vb, out);
      for (let i = x, j = y; i < u; i++, j++) out.push([i, j]);
      recurse(a, b, u, a1, v, b1, vf, vb, out);
    }
  }
  for (let k = 0; k < s; k++) out.push([suffixA + k, suffixB + k]);
}

/** Finds the middle snake of the edit graph of a[a0..a1) and b[b0..b1). Returns [x, y, u, v]. */
function middleSnake(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  vf: Int32Array,
  vb: Int32Array,
): [number, number, number, number] {
  const n = a1 - a0;
  const m = b1 - b0;
  const delta = n - m;
  const odd = (delta & 1) !== 0;
  const off = n + m + 1;
  const max = Math.ceil((n + m) / 2);
  vf[off + 1] = 0;
  vb[off + 1] = 0;
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && vf[off + k - 1]! < vf[off + k + 1]!) ? vf[off + k + 1]! : vf[off + k - 1]! + 1;
      let y = x - k;
      const sx = x;
      const sy = y;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      vf[off + k] = x;
      const kb = delta - k;
      if (odd && kb >= -(d - 1) && kb <= d - 1 && x + vb[off + kb]! >= n) {
        return [a0 + sx, b0 + sy, a0 + x, b0 + y];
      }
    }
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && vb[off + k - 1]! < vb[off + k + 1]!) ? vb[off + k + 1]! : vb[off + k - 1]! + 1;
      let y = x - k;
      const sx = x;
      const sy = y;
      while (x < n && y < m && a[a1 - 1 - x] === b[b1 - 1 - y]) {
        x++;
        y++;
      }
      vb[off + k] = x;
      const kf = delta - k;
      if (!odd && kf >= -d && kf <= d && x + vf[off + kf]! >= n) {
        return [a1 - x, b1 - y, a1 - sx, b1 - sy];
      }
    }
  }
  // Unreachable for valid input.
  return [a0, b0, a1, b1];
}
