import type { DiffResult } from "../types/ops.ts";
import { assemble } from "./assemble.ts";
import { LineContext } from "./lines.ts";
import { pairLines } from "./pair.ts";
import { splitText } from "./text.ts";
import { getTokenizer, languageFromPath, type TokenizedText } from "./tokenize/index.ts";

export { splitText } from "./text.ts";
export { carrier, lineMap, opAt, remapRange } from "./anchors.ts";
export type { Carry, VersionedFile } from "./anchors.ts";
export { getTokenizer, isWord, languageFromPath, makeLexer, registerTokenizer } from "./tokenize/index.ts";
export type { Token, TokenKind, Tokenizer, TokenizedText } from "./tokenize/index.ts";
export { decodeTokens, encodeTokens, TOKEN_KINDS } from "./tokenize/wire.ts";

export interface DiffOptions {
  /** Language id of a registered tokenizer. Wins over `path`. */
  language?: string;
  /** Used to guess the language when `language` is not given. */
  path?: string;
  /**
   * Tokens of both texts from a syntax tree (see `src/syntax/`). Wins over the line tokenizer;
   * ignored unless both sides' line counts match their texts.
   */
  tokens?: { before: TokenizedText; after: TokenizedText };
  /** Name of the grammar that produced `tokens`, reported as `syntax` in the result. */
  syntax?: string;
}

/** Pure: compares two texts and returns the detected operations. */
export function diffFile(before: string, after: string, opts: DiffOptions = {}): DiffResult {
  const language = opts.language ?? (opts.path ? languageFromPath(opts.path) : "generic");
  const tokenizer = getTokenizer(language);
  const a = splitText(before);
  const b = splitText(after);
  const ctx = new LineContext(tokenizer);
  // Both sides or neither: tokens from two tokenizers would not compare.
  const t = opts.tokens && fits(opts.tokens.before, a.lines.length) && fits(opts.tokens.after, b.lines.length) ? opts.tokens : undefined;
  const A = ctx.build(a.lines, t?.before);
  const B = ctx.build(b.lines, t?.after);
  const { ops, summary } = assemble(pairLines(ctx, A, B));
  const syntax = opts.syntax !== undefined && t ? { syntax: opts.syntax } : {};
  return { language: tokenizer.language, ...syntax, before: a.info, after: b.info, ops, summary };
}

const fits = (t: TokenizedText, lines: number) => t.lines.length === lines && (!t.closes || t.closes.length === lines);
