import { getTokenizer, splitText } from "../engine/index.ts";
import type { Token, TokenKind } from "../engine/index.ts";
import type { DiffResult, LinePair, Op, TokenOp } from "../types/ops.ts";
import { DEFAULT_TIMELINE } from "./config.ts";

export type GlyphRole = "keep" | "move" | "delete" | "insert" | "swapOut" | "swapIn";

/** A token's start and end place. x is in visual columns, y in 0-based lines. */
export interface PlannedGlyph {
  text: string;
  token: TokenKind;
  role: GlyphRole;
  /** Part of a moved block: travels on the arc. */
  moving: boolean;
  /** A swap that belongs to a rename op. */
  rename: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface MorphPlan {
  glyphs: PlannedGlyph[];
  linesBefore: number;
  linesAfter: number;
}

/**
 * Static part of the morph: where every glyph starts and ends. Computed once per file from the
 * texts and the ops; `frame()` then interpolates it for any t.
 */
export function planMorph(before: string, after: string, diff: DiffResult, tabSize = DEFAULT_TIMELINE.tabSize): MorphPlan {
  const tok = getTokenizer(diff.language);
  const A = side(splitText(before).lines, tok.tokenize, tabSize);
  const B = side(splitText(after).lines, tok.tokenize, tabSize);
  const glyphs: PlannedGlyph[] = [];
  const parents = new Map(diff.ops.map((op) => [op.id, op]));
  const isMoving = (op: Op) => op.kind === "move" || (op.parent !== undefined && parents.get(op.parent)?.kind === "move");

  const keepPairs = (pairs: LinePair[], role: GlyphRole, moving: boolean) => {
    for (const p of pairs) {
      const ta = A.range(p.before.start, p.before.end);
      const tb = B.range(p.after.start, p.after.end);
      for (let k = 0; k < ta.length && k < tb.length; k++) {
        const a = ta[k]!;
        const b = tb[k]!;
        glyphs.push({ text: b.token.text, token: b.token.kind, role, moving, rename: false, x0: a.x, y0: a.y, x1: b.x, y1: b.y });
      }
    }
  };

  for (const op of diff.ops) {
    const moving = isMoving(op);
    switch (op.kind) {
      case "same": {
        const n = op.before.end - op.before.start + 1;
        const pairs: LinePair[] = [];
        for (let k = 0; k < n; k++) {
          pairs.push({ before: { start: op.before.start + k, end: op.before.start + k }, after: { start: op.after.start + k, end: op.after.start + k } });
        }
        keepPairs(pairs, "keep", false);
        break;
      }
      case "shift":
        keepPairs(op.pairs, "keep", false);
        break;
      case "move":
        keepPairs(op.pairs, "move", true);
        break;
      case "edit":
        for (const p of op.pairs) for (const t of p.tokens) glyphs.push(...editGlyphs(t, p, A, B, moving));
        break;
      case "delete":
        for (const g of A.range(op.before.start, op.before.end)) {
          glyphs.push({ text: g.token.text, token: g.token.kind, role: "delete", moving, rename: false, x0: g.x, y0: g.y, x1: g.x, y1: g.y });
        }
        break;
      case "insert":
        for (const g of B.range(op.after.start, op.after.end)) {
          glyphs.push({ text: g.token.text, token: g.token.kind, role: "insert", moving, rename: false, x0: g.x, y0: g.y, x1: g.x, y1: g.y });
        }
        break;
      case "rename":
        break;
    }
  }
  return { glyphs, linesBefore: A.count, linesAfter: B.count };
}

interface Placed {
  token: Token;
  x: number;
  y: number;
}

interface Side {
  count: number;
  /** Tokens of 1-based lines start..end, in order. */
  range(start: number, end: number): Placed[];
  /** The token at a 1-based line and column. */
  at(line: number, col: number): Placed;
}

function side(lines: string[], tokenize: (l: string) => Token[], tabSize: number): Side {
  const placed = lines.map((text, y) => {
    const cols = visualColumns(text, tabSize);
    return tokenize(text).map((token) => ({ token, x: cols[token.col]!, y }));
  });
  return {
    count: lines.length,
    range: (start, end) => placed.slice(start - 1, end).flat(),
    at: (line, col) => {
      const p = placed[line - 1]?.find((g) => g.token.col === col - 1);
      if (!p) throw new Error(`timeline: no token at ${line}:${col}`);
      return p;
    },
  };
}

/** Visual column of every character offset, expanding tabs. */
export function visualColumns(text: string, tabSize: number): number[] {
  const out: number[] = new Array(text.length + 1);
  let x = 0;
  for (let i = 0; i < text.length; i++) {
    out[i] = x;
    x = text[i] === "\t" ? x + tabSize - (x % tabSize) : x + 1;
  }
  out[text.length] = x;
  return out;
}

function editGlyphs(t: TokenOp, p: LinePair, A: Side, B: Side, moving: boolean): PlannedGlyph[] {
  // Tokens that only exist on one side ride along with their line, so they don't detach mid-fade.
  const alongAfter = (line: number) => Math.min(p.after.start + (line - p.before.start), p.after.end) - 1;
  const alongBefore = (line: number) => Math.min(p.before.start + (line - p.after.start), p.before.end) - 1;
  switch (t.kind) {
    case "keep": {
      const a = A.at(t.before.line, t.before.col);
      const b = B.at(t.after.line, t.after.col);
      return [{ text: a.token.text, token: a.token.kind, role: moving ? "move" : "keep", moving, rename: false, x0: a.x, y0: a.y, x1: b.x, y1: b.y }];
    }
    case "delete": {
      const a = A.at(t.before.line, t.before.col);
      return [{ text: a.token.text, token: a.token.kind, role: "delete", moving, rename: false, x0: a.x, y0: a.y, x1: a.x, y1: alongAfter(t.before.line) }];
    }
    case "insert": {
      const b = B.at(t.after.line, t.after.col);
      return [{ text: b.token.text, token: b.token.kind, role: "insert", moving, rename: false, x0: b.x, y0: alongBefore(t.after.line), x1: b.x, y1: b.y }];
    }
    case "swap": {
      const a = A.at(t.before.line, t.before.col);
      const b = B.at(t.after.line, t.after.col);
      const rename = t.rename !== undefined;
      return [
        { text: a.token.text, token: a.token.kind, role: "swapOut", moving, rename, x0: a.x, y0: a.y, x1: b.x, y1: b.y },
        { text: b.token.text, token: b.token.kind, role: "swapIn", moving, rename, x0: a.x, y0: a.y, x1: b.x, y1: b.y },
      ];
    }
  }
}
