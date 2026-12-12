import { Interner } from "./intern.ts";
import type { Token, Tokenizer } from "./tokenize/index.ts";

export interface Line {
  text: string;
  tokens: Token[];
  /** Interned token texts, in order. */
  ids: Int32Array;
  /** The same ids sorted, for fast multiset comparison. */
  sorted: Int32Array;
  /** Sum of token weights (punctuation weighs less than words). */
  weight: number;
  /** Interned token sequence: equal keys mean equal tokens, ignoring whitespace. */
  key: number;
  /** Blank, or nothing but a few brackets / separators. Follows its neighbours instead of anchoring. */
  trivial: boolean;
}

/** Shared interning state for one before/after comparison. */
export class LineContext {
  readonly tokens = new Interner();
  readonly keys = new Interner();
  /** Weight per interned token id. */
  readonly tokenWeight: number[] = [];

  constructor(readonly tokenizer: Tokenizer) {}

  build(texts: string[]): Line[] {
    return texts.map((text) => this.line(text));
  }

  private line(text: string): Line {
    const tokens = this.tokenizer.tokenize(text);
    const ids = new Int32Array(tokens.length);
    let weight = 0;
    let trivial = tokens.length <= 3;
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k]!;
      const id = this.tokens.id(t.text);
      ids[k] = id;
      const w = t.kind === "punct" ? PUNCT_WEIGHT : 1;
      this.tokenWeight[id] = w;
      weight += w;
      if (trivial && !TRIVIAL_TOKENS.has(t.text)) trivial = false;
    }
    const sorted = ids.slice().sort();
    const key = this.keys.id(tokens.map((t) => t.text).join("\u0001"));
    return { text, tokens, ids, sorted, weight, key, trivial };
  }

  /** Weighted Dice coefficient of two token multisets, in [0, 1]. */
  dice(x: Int32Array, xw: number, y: Int32Array, yw: number): number {
    if (xw === 0 || yw === 0) return 0;
    let i = 0;
    let j = 0;
    let common = 0;
    while (i < x.length && j < y.length) {
      const a = x[i]!;
      const b = y[j]!;
      if (a === b) {
        common += this.tokenWeight[a]!;
        i++;
        j++;
      } else if (a < b) i++;
      else j++;
    }
    return (2 * common) / (xw + yw);
  }
}

const PUNCT_WEIGHT = 0.3;
const TRIVIAL_TOKENS = new Set(["{", "}", "(", ")", "[", "]", ";", ",", ":", "};", "});"]);

export function mergeSorted(x: Int32Array, y: Int32Array): Int32Array {
  const out = new Int32Array(x.length + y.length);
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < x.length && j < y.length) out[k++] = x[i]! <= y[j]! ? x[i++]! : y[j++]!;
  while (i < x.length) out[k++] = x[i++]!;
  while (j < y.length) out[k++] = y[j++]!;
  return out;
}
