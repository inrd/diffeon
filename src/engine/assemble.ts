import type {
  DeleteOp,
  EditOp,
  EditPair,
  InsertOp,
  LinePair,
  LineRange,
  MoveOp,
  Op,
  OpKind,
  OpsSummary,
  RenameOp,
  RenameSite,
  SameOp,
  ShiftOp,
} from "../types/ops.ts";
import { OP_KINDS } from "../types/ops.ts";
import type { Line } from "./lines.ts";
import { myers } from "./myers.ts";
import type { Group, Pairing } from "./pair.ts";
import { spine } from "./spine.ts";
import { diffTokens } from "./tokendiff.ts";

export const MOVES = {
  /** Off-spine groups this close (in lines, both sides) join one moved block. */
  maxGap: 3,
  /** A block with a single non-trivial line is a move only if unedited and longer than this many tokens. */
  minLoneTokens: 4,
} as const;

/** An op before ids are assigned. `pos` orders ops along the after side. */
type Draft = { op: Op; pos: number; children: Draft[] };

const range = (a: number, b: number): LineRange => ({ start: a + 1, end: b });
const pairOf = (g: Group): LinePair => ({ before: range(g.a0, g.a1), after: range(g.b0, g.b1) });

export function assemble(P: Pairing): { ops: Op[]; summary: OpsSummary } {
  const { A, B } = P;
  const groups = P.live();
  const keep = spine(groups, B.length);

  // Moved blocks: off-spine groups that sit next to each other on both sides.
  const blocks: Group[][] = [];
  for (const g of groups) {
    if (keep.has(g)) continue;
    const cur = blocks[blocks.length - 1];
    const last = cur?.[cur.length - 1];
    if (cur && last && joinable(P, last, g)) cur.push(g);
    else blocks.push([g]);
  }
  // A block of only brackets / blank lines, or one line that is short or also edited, is weak
  // evidence of a move: show it as delete + insert instead.
  const moves = blocks.filter((block) => {
    const real = nonTrivialLines(A, block);
    const lone = real.length === 1 ? P.groups[P.mapA[real[0]!]!]! : null;
    const worth = real.length > 1 || (lone !== null && lone.tokenEqual && A[real[0]!]!.tokens.length > MOVES.minLoneTokens);
    if (!worth) for (const g of block) P.remove(P.mapA[g.a0]!);
    return worth;
  });

  // After-position of the closest spine line above each before line, to place deletions.
  const spineAfter = new Float64Array(A.length + 1);
  let lastB = -0.5;
  for (let i = 0; i < A.length; i++) {
    spineAfter[i] = lastB;
    const gi = P.mapA[i]!;
    if (gi >= 0 && keep.has(P.groups[gi]!)) lastB = P.groups[gi]!.b1 - 0.5;
  }

  const drafts: Draft[] = [];
  const inMove = new Uint8Array(A.length);
  const inMoveB = new Uint8Array(B.length);

  // Spine groups: same / shift / edit, merged into contiguous runs.
  const spineGroups = groups.filter((g) => keep.has(g) && P.groups[P.mapA[g.a0]!] === g);
  for (const run of runs(spineGroups, classify)) drafts.push(spineDraft(A, B, run));

  for (const block of moves) {
    const first = block[0]!;
    const last = block[block.length - 1]!;
    for (let i = first.a0; i < last.a1; i++) inMove[i] = 1;
    for (let j = first.b0; j < last.b1; j++) inMoveB[j] = 1;
    const children: Draft[] = [];
    for (const run of runs(block.filter((g) => !g.tokenEqual), () => "edit")) children.push(editDraft(A, B, run));
    const localAfter = (i: number) => {
      let p = first.b0 - 0.5;
      for (const g of block) if (g.a1 <= i) p = g.b1 - 0.5;
      return p;
    };
    for (const [a0, a1] of unpairedRuns(P.mapA, first.a0, last.a1)) children.push(deleteDraft(A, a0, a1, localAfter(a0)));
    for (const [b0, b1] of unpairedRuns(P.mapB, first.b0, last.b1)) children.push(insertDraft(B, b0, b1));
    const pairs = block.filter((g) => g.tokenEqual);
    const op: MoveOp = {
      id: "",
      kind: "move",
      before: range(first.a0, last.a1),
      after: range(first.b0, last.b1),
      pure: children.length === 0,
      whitespaceChanged: pairs.some((g) => !g.exact),
      pairs: pairs.map(pairOf),
      children: [],
    };
    drafts.push({ op, pos: first.b0, children });
  }

  for (const [a0, a1] of unpairedRuns(P.mapA, 0, A.length)) {
    if (!inMove[a0]) drafts.push(deleteDraft(A, a0, a1, spineAfter[a0]!));
  }
  for (const [b0, b1] of unpairedRuns(P.mapB, 0, B.length)) {
    if (!inMoveB[b0]) drafts.push(insertDraft(B, b0, b1));
  }

  // Number ops in after-side reading order, children right after their parent.
  const byPos = (x: Draft, y: Draft) => x.pos - y.pos || (x.op.before?.start ?? 0) - (y.op.before?.start ?? 0);
  drafts.sort(byPos);
  const ops: Op[] = [];
  let next = 1;
  for (const d of drafts) {
    d.op.id = `op-${next++}`;
    ops.push(d.op);
    d.children.sort(byPos);
    for (const c of d.children) {
      c.op.id = `op-${next++}`;
      c.op.parent = d.op.id;
      ops.push(c.op);
      if (d.op.kind === "move") d.op.children.push(c.op.id);
    }
  }

  for (const r of renames(ops, next)) ops.push(r);
  return { ops, summary: summarize(ops, A, B) };
}

function joinable(P: Pairing, p: Group, g: Group): boolean {
  if (g.a0 < p.a1 || g.b0 < p.b1) return false;
  if (g.a0 - p.a1 > MOVES.maxGap || g.b0 - p.b1 > MOVES.maxGap) return false;
  return P.freeA(p.a1, g.a0) && P.freeB(p.b1, g.b0);
}

function nonTrivialLines(A: Line[], block: Group[]): number[] {
  const out: number[] = [];
  for (const g of block) for (let i = g.a0; i < g.a1; i++) if (!A[i]!.trivial) out.push(i);
  return out;
}

type SpineKind = "same" | "shift" | "edit";
const classify = (g: Group): SpineKind => (g.exact ? "same" : g.tokenEqual ? "shift" : "edit");

/** Splits groups (sorted by a0) into maximal runs of one kind that are contiguous on both sides. */
function runs<K extends string>(groups: Group[], kind: (g: Group) => K): Array<{ kind: K; groups: Group[] }> {
  const out: Array<{ kind: K; groups: Group[] }> = [];
  for (const g of groups) {
    const k = kind(g);
    const cur = out[out.length - 1];
    const last = cur?.groups[cur.groups.length - 1];
    if (cur && last && cur.kind === k && last.a1 === g.a0 && last.b1 === g.b0) cur.groups.push(g);
    else out.push({ kind: k, groups: [g] });
  }
  return out;
}

function unpairedRuns(map: Int32Array, from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = from; i < to; i++) {
    if (map[i] !== -1) continue;
    let k = i;
    while (k < to && map[k] === -1) k++;
    out.push([i, k]);
    i = k;
  }
  return out;
}

function spineDraft(A: Line[], B: Line[], run: { kind: SpineKind; groups: Group[] }): Draft {
  if (run.kind === "edit") return editDraft(A, B, run);
  const first = run.groups[0]!;
  const last = run.groups[run.groups.length - 1]!;
  const before = range(first.a0, last.a1);
  const after = range(first.b0, last.b1);
  const op: SameOp | ShiftOp =
    run.kind === "same"
      ? { id: "", kind: "same", before, after }
      : { id: "", kind: "shift", before, after, pairs: run.groups.map(pairOf) };
  return { op, pos: first.b0, children: [] };
}

function editDraft(A: Line[], B: Line[], run: { groups: Group[] }): Draft {
  const first = run.groups[0]!;
  const last = run.groups[run.groups.length - 1]!;
  const pairs: EditPair[] = run.groups.map((g) => {
    const p: EditPair = { ...pairOf(g), tokens: diffTokens(A, g.a0, g.a1, B, g.b0, g.b1) };
    if (g.a1 - g.a0 < g.b1 - g.b0) p.shape = "split";
    else if (g.a1 - g.a0 > g.b1 - g.b0) p.shape = "merge";
    return p;
  });
  const op: EditOp = {
    id: "",
    kind: "edit",
    before: range(first.a0, last.a1),
    after: range(first.b0, last.b1),
    pairs,
    renameOnly: false,
  };
  return { op, pos: first.b0, children: [] };
}

function deleteDraft(A: Line[], a0: number, a1: number, pos: number): Draft {
  const op: DeleteOp = { id: "", kind: "delete", before: range(a0, a1), after: null, trivial: allTrivial(A, a0, a1) };
  return { op, pos, children: [] };
}

function insertDraft(B: Line[], b0: number, b1: number): Draft {
  const op: InsertOp = { id: "", kind: "insert", before: null, after: range(b0, b1), trivial: allTrivial(B, b0, b1) };
  return { op, pos: b0, children: [] };
}

function allTrivial(L: Line[], l0: number, l1: number): boolean {
  for (let i = l0; i < l1; i++) if (!L[i]!.trivial) return false;
  return true;
}

/** The same identifier swap at two or more sites becomes a rename op linked from each swap. */
function renames(ops: Op[], firstId: number): RenameOp[] {
  const sites = new Map<string, { from: string; to: string; sites: RenameSite[]; swaps: Array<{ rename?: string }> }>();
  for (const op of ops) {
    if (op.kind !== "edit") continue;
    for (const p of op.pairs) {
      for (const t of p.tokens) {
        if (t.kind !== "swap") continue;
        const key = `${t.before.text}\u0000${t.after.text}`;
        let e = sites.get(key);
        if (!e) sites.set(key, (e = { from: t.before.text, to: t.after.text, sites: [], swaps: [] }));
        e.sites.push({ before: { line: t.before.line, col: t.before.col }, after: { line: t.after.line, col: t.after.col }, op: op.id });
        e.swaps.push(t);
      }
    }
  }
  const out: RenameOp[] = [];
  let id = firstId;
  for (const e of sites.values()) {
    if (e.sites.length < 2) continue;
    const op: RenameOp = { id: `op-${id++}`, kind: "rename", before: null, after: null, from: e.from, to: e.to, sites: e.sites };
    for (const s of e.swaps) s.rename = op.id;
    out.push(op);
  }
  for (const op of ops) {
    if (op.kind !== "edit") continue;
    op.renameOnly = op.pairs.every((p) => p.tokens.every((t) => t.kind === "keep" || (t.kind === "swap" && t.rename !== undefined)));
  }
  return out;
}

function summarize(ops: Op[], A: Line[], B: Line[]): OpsSummary {
  const counts = Object.fromEntries(OP_KINDS.map((k) => [k, 0])) as Record<OpKind, number>;
  let deleted = 0;
  let inserted = 0;
  for (const op of ops) {
    counts[op.kind]++;
    if (op.kind === "delete") deleted += nonBlank(A, op.before);
    if (op.kind === "insert") inserted += nonBlank(B, op.after);
  }
  const ids = new Map<string, number>();
  const id = (s: string) => {
    let k = ids.get(s);
    if (k === undefined) ids.set(s, (k = ids.size));
    return k;
  };
  const same = myers(A.map((l) => id(l.text)), B.map((l) => id(l.text))).length;
  return {
    ops: counts,
    changedLines: { deleted, inserted },
    classic: { deleted: A.length - same, added: B.length - same },
  };
}

function nonBlank(L: Line[], r: LineRange): number {
  let n = 0;
  for (let i = r.start - 1; i < r.end; i++) if (L[i]!.text.trim() !== "") n++;
  return n;
}
