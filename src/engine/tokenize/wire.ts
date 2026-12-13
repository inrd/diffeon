import type { WireTokens } from "../../types/session.ts";
import type { Token, TokenKind } from "./types.ts";

/** Kind codes of `WireTokens`. Append only: the browser and server must agree. */
export const TOKEN_KINDS: readonly TokenKind[] = ["keyword", "identifier", "number", "string", "comment", "punct"];

const CODE = new Map(TOKEN_KINDS.map((k, i) => [k, i]));

export function encodeTokens(lines: Token[][]): WireTokens {
  return lines.map((toks) => {
    const out: number[] = [];
    for (const t of toks) out.push(t.col, t.text.length, CODE.get(t.kind)!);
    return out;
  });
}

/** Rebuilds tokens against the texts' lines. Undefined when they don't fit those lines. */
export function decodeTokens(lines: string[], wire: WireTokens): Token[][] | undefined {
  if (wire.length !== lines.length) return undefined;
  const out: Token[][] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const w = wire[i]!;
    if (w.length % 3 !== 0) return undefined;
    const toks: Token[] = [];
    for (let k = 0; k < w.length; k += 3) {
      const col = w[k]!;
      const len = w[k + 1]!;
      const kind = TOKEN_KINDS[w[k + 2]!];
      if (!kind || col < 0 || len <= 0 || col + len > line.length) return undefined;
      toks.push({ text: line.slice(col, col + len), col, kind });
    }
    out.push(toks);
  }
  return out;
}
