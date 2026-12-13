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
  /** Id of the op that produced this glyph. */
  op: string;
  /**
   * Set for the tokens of a wholly deleted or inserted line: both ends are in that side's
   * coordinates (the line fades in place, it does not travel). Otherwise y0 is a before line and y1
   * an after line.
   */
  lineOnly?: "before" | "after";
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** `fold` marks the row standing for a folded run of unchanged lines (regions only). */
export type BandKind = "shift" | "move" | "edit" | "delete" | "insert" | "fold";

/**
 * A highlighted run of lines (a changed line pair, a moved line, a deleted or inserted block).
 * y/h are 0-based line and height on each side; `lineOnly` as for glyphs.
 */
export interface PlannedBand {
  kind: BandKind;
  op: string;
  moving: boolean;
  lineOnly?: "before" | "after";
  y0: number;
  h0: number;
  y1: number;
  h1: number;
}

export interface MorphPlan {
  glyphs: PlannedGlyph[];
  bands: PlannedBand[];
  linesBefore: number;
  linesAfter: number;
  /** The 1-based line number shown on each row (0 for a fold row), when rows are not plain lines. */
  numbers?: { before: number[]; after: number[] };
}

/**
 * Static part of the morph: where every glyph starts and ends. Computed once per file from the
 * texts and the ops; `frame()` then interpolates it for any t. `tokens`: the syntax tokens the
 * ops were computed from (`ReviewFile.tokens`), required when `diff.syntax` is set.
 */
export function planMorph(
  before: string,
  after: string,
  diff: DiffResult,
  tabSize = DEFAULT_TIMELINE.tabSize,
  tokens?: { before: Token[][]; after: Token[][] },
): MorphPlan {
  // Token ops point at the tokens the engine compared: the syntax tokens when it had them.
  const tok = getTokenizer(diff.language);
  const linesA = splitText(before).lines;
  const linesB = splitText(after).lines;
  const given = diff.syntax !== undefined && tokens && tokens.before.length === linesA.length && tokens.after.length === linesB.length ? tokens : undefined;
  const A = side(linesA, given ? (_, y) => given.before[y]! : tok.tokenize, tabSize);
  const B = side(linesB, given ? (_, y) => given.after[y]! : tok.tokenize, tabSize);
  const glyphs: PlannedGlyph[] = [];
  const bands: PlannedBand[] = [];
  const band = (kind: BandKind, op: string, moving: boolean, p: LinePair) =>
    bands.push({ kind, op, moving, y0: p.before.start - 1, h0: p.before.end - p.before.start + 1, y1: p.after.start - 1, h1: p.after.end - p.after.start + 1 });
  const parents = new Map(diff.ops.map((op) => [op.id, op]));
  const isMoving = (op: Op) => op.kind === "move" || (op.parent !== undefined && parents.get(op.parent)?.kind === "move");

  const keepPairs = (op: string, pairs: LinePair[], role: GlyphRole, moving: boolean) => {
    for (const p of pairs) {
      const ta = A.range(p.before.start, p.before.end);
      const tb = B.range(p.after.start, p.after.end);
      for (let k = 0; k < ta.length && k < tb.length; k++) {
        const a = ta[k]!;
        const b = tb[k]!;
        glyphs.push({ text: b.token.text, token: b.token.kind, role, moving, rename: false, op, x0: a.x, y0: a.y, x1: b.x, y1: b.y });
      }
    }
  };

  for (const op of diff.ops) {
    const moving = isMoving(op);
    switch (op.kind) {
      case "same": {
        // Identical text, so each glyph keeps its x. Tokens are taken from the after side: with
        // syntax tokens, the same text can be split differently on each side (a parse error
        // elsewhere in one file), so the two sides' tokens are not zipped.
        const n = op.before.end - op.before.start + 1;
        for (let k = 0; k < n; k++) {
          const y0 = op.before.start + k - 1;
          for (const b of B.range(op.after.start + k, op.after.start + k)) {
            glyphs.push({ text: b.token.text, token: b.token.kind, role: "keep", moving: false, rename: false, op: op.id, x0: b.x, y0, x1: b.x, y1: b.y });
          }
        }
        break;
      }
      case "shift":
        keepPairs(op.id, op.pairs, "keep", false);
        for (const p of op.pairs) band("shift", op.id, false, p);
        break;
      case "move":
        keepPairs(op.id, op.pairs, "move", true);
        for (const p of op.pairs) band("move", op.id, true, p);
        break;
      case "edit":
        for (const p of op.pairs) {
          for (const t of p.tokens) glyphs.push(...editGlyphs(op.id, t, p, A, B, moving));
          band("edit", op.id, moving, p);
        }
        break;
      case "delete": {
        for (const g of A.range(op.before.start, op.before.end)) {
          glyphs.push({ text: g.token.text, token: g.token.kind, role: "delete", moving, rename: false, op: op.id, lineOnly: "before", x0: g.x, y0: g.y, x1: g.x, y1: g.y });
        }
        const y = op.before.start - 1;
        const h = op.before.end - op.before.start + 1;
        bands.push({ kind: "delete", op: op.id, moving, lineOnly: "before", y0: y, h0: h, y1: y, h1: h });
        break;
      }
      case "insert": {
        for (const g of B.range(op.after.start, op.after.end)) {
          glyphs.push({ text: g.token.text, token: g.token.kind, role: "insert", moving, rename: false, op: op.id, lineOnly: "after", x0: g.x, y0: g.y, x1: g.x, y1: g.y });
        }
        const y = op.after.start - 1;
        const h = op.after.end - op.after.start + 1;
        bands.push({ kind: "insert", op: op.id, moving, lineOnly: "after", y0: y, h0: h, y1: y, h1: h });
        break;
      }
      case "rename":
        break;
    }
  }
  return { glyphs, bands, linesBefore: A.count, linesAfter: B.count };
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

function side(lines: string[], tokenize: (line: string, y: number) => Token[], tabSize: number): Side {
  const placed = lines.map((text, y) => {
    const cols = visualColumns(text, tabSize);
    return tokenize(text, y).map((token) => ({ token, x: cols[token.col]!, y }));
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

function editGlyphs(op: string, t: TokenOp, p: LinePair, A: Side, B: Side, moving: boolean): PlannedGlyph[] {
  // Tokens that only exist on one side ride along with their line, so they don't detach mid-fade.
  const alongAfter = (line: number) => Math.min(p.after.start + (line - p.before.start), p.after.end) - 1;
  const alongBefore = (line: number) => Math.min(p.before.start + (line - p.after.start), p.before.end) - 1;
  switch (t.kind) {
    case "keep": {
      const a = A.at(t.before.line, t.before.col);
      const b = B.at(t.after.line, t.after.col);
      return [{ text: a.token.text, token: a.token.kind, role: moving ? "move" : "keep", moving, rename: false, op, x0: a.x, y0: a.y, x1: b.x, y1: b.y }];
    }
    case "delete": {
      const a = A.at(t.before.line, t.before.col);
      return [{ text: a.token.text, token: a.token.kind, role: "delete", moving, rename: false, op, x0: a.x, y0: a.y, x1: a.x, y1: alongAfter(t.before.line) }];
    }
    case "insert": {
      const b = B.at(t.after.line, t.after.col);
      return [{ text: b.token.text, token: b.token.kind, role: "insert", moving, rename: false, op, x0: b.x, y0: alongBefore(t.after.line), x1: b.x, y1: b.y }];
    }
    case "swap": {
      const a = A.at(t.before.line, t.before.col);
      const b = B.at(t.after.line, t.after.col);
      const rename = t.rename !== undefined;
      return [
        { text: a.token.text, token: a.token.kind, role: "swapOut", moving, rename, op, x0: a.x, y0: a.y, x1: b.x, y1: b.y },
        { text: b.token.text, token: b.token.kind, role: "swapIn", moving, rename, op, x0: a.x, y0: a.y, x1: b.x, y1: b.y },
      ];
    }
  }
}
