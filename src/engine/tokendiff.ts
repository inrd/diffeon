import type { Line } from "./lines.ts";
import { myers } from "./myers.ts";
import type { TokenOp, TokenRef } from "../types/ops.ts";
import { isWord, type TokenKind } from "./tokenize/index.ts";

/** Token LCS between a run of before lines and a run of after lines; detects word swaps. */
export function diffTokens(A: Line[], a0: number, a1: number, B: Line[], b0: number, b1: number): TokenOp[] {
  const ta = flatten(A, a0, a1);
  const tb = flatten(B, b0, b1);
  const matches = myers(
    ta.map((t) => t.id),
    tb.map((t) => t.id),
  );
  const out: TokenOp[] = [];
  let pa = 0;
  let pb = 0;
  for (const [x, y] of [...matches, [ta.length, tb.length] as [number, number]]) {
    if (x - pa === 1 && y - pb === 1 && ta[pa]!.word && ta[pa]!.word === tb[pb]!.word) {
      out.push({ kind: "swap", before: ta[pa]!.ref, after: tb[pb]!.ref });
    } else {
      for (let k = pa; k < x; k++) out.push({ kind: "delete", before: ta[k]!.ref });
      for (let k = pb; k < y; k++) out.push({ kind: "insert", after: tb[k]!.ref });
    }
    if (x < ta.length) out.push({ kind: "keep", before: ta[x]!.ref, after: tb[y]!.ref });
    pa = x + 1;
    pb = y + 1;
  }
  return out;
}

interface FlatToken {
  id: number;
  /** The token's kind when it is a word (identifier, or a word in a comment or string): only words
   *  of the same kind swap. */
  word: TokenKind | null;
  ref: TokenRef;
}

function flatten(L: Line[], l0: number, l1: number): FlatToken[] {
  const out: FlatToken[] = [];
  for (let i = l0; i < l1; i++) {
    const line = L[i]!;
    line.tokens.forEach((t, k) =>
      out.push({ id: line.ids[k]!, word: isWord(t) ? t.kind : null, ref: { line: i + 1, col: t.col + 1, text: t.text } }),
    );
  }
  return out;
}
