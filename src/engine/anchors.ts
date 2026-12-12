import type { FileOps, LineRange } from "../types/ops.ts";
import { myers } from "./myers.ts";
import { splitText } from "./text.ts";

/**
 * Carrying line anchors (notes, comments, tour stops, the current region) from one version of a
 * changeset to the next, as watch mode recomputes it. Pure.
 *
 * Rule: an anchor keeps its file and side. Its lines follow their text: each line of the old range
 * that is still there unchanged (by a line diff of the old and new text of that side) maps to its
 * new number, and the new range spans the first to the last such line. A range none of whose lines
 * survived, or whose file left the changeset (or was renamed), has no new place: the caller marks
 * it outdated.
 */

/** `map[i]` is the new 1-based line of old line `i + 1`, or 0 when that line did not survive. */
export function lineMap(oldText: string, newText: string): Int32Array {
  const a = splitText(oldText).lines;
  const b = splitText(newText).lines;
  const map = new Int32Array(a.length);
  if (oldText === newText) {
    for (let i = 0; i < a.length; i++) map[i] = i + 1;
    return map;
  }
  const ids = new Map<string, number>();
  const intern = (lines: string[]) => Int32Array.from(lines, (l) => ids.get(l) ?? (ids.set(l, ids.size), ids.size - 1));
  for (const [i, j] of myers(intern(a), intern(b))) map[i] = j + 1;
  return map;
}

/** Where `r` (old lines) is in the new text, or null when none of its lines survived. */
export function remapRange(map: Int32Array, r: LineRange): LineRange | null {
  let start = 0;
  let end = 0;
  for (let l = Math.max(1, r.start); l <= Math.min(r.end, map.length); l++) {
    const n = map[l - 1]!;
    if (n === 0) continue;
    if (start === 0) start = n;
    end = n;
  }
  return start === 0 ? null : { start, end };
}

/** One file of a changeset version, as far as anchors care. */
export interface VersionedFile {
  path: string;
  before: string;
  after: string;
}

export type Carry = (file: string, side: "before" | "after", lines: LineRange) => LineRange | null;

/** Carries anchors from the `prev` version of a changeset to `next`. Line maps are built lazily, once per file side. */
export function carrier(prev: readonly VersionedFile[], next: readonly VersionedFile[]): Carry {
  const oldByPath = new Map(prev.map((f) => [f.path, f]));
  const newByPath = new Map(next.map((f) => [f.path, f]));
  const maps = new Map<string, Int32Array>();
  return (file, side, lines) => {
    const o = oldByPath.get(file);
    const n = newByPath.get(file);
    if (!o || !n) return null;
    const key = `${side}\0${file}`;
    let map = maps.get(key);
    if (!map) maps.set(key, (map = lineMap(o[side], n[side])));
    return remapRange(map, lines);
  };
}

/**
 * The changed op a range is about: the smallest changed op whose range on that side overlaps it,
 * when exactly one smallest one does. Unchanged lines (and renames, which have no range) have no op.
 */
export function opAt(ops: FileOps, side: "before" | "after", lines: LineRange): string | undefined {
  let best: { id: string; size: number } | undefined;
  let tie = false;
  for (const o of ops.ops) {
    if (o.kind === "same" || o.kind === "rename") continue;
    const r = o[side];
    if (!r || r.end < lines.start || r.start > lines.end) continue;
    const size = r.end - r.start;
    if (!best || size < best.size) {
      best = { id: o.id, size };
      tie = false;
    } else if (size === best.size) {
      tie = true;
    }
  }
  return best && !tie ? best.id : undefined;
}
