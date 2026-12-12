import type { DiffResult } from "../types/ops.ts";
import { assemble } from "./assemble.ts";
import { LineContext } from "./lines.ts";
import { pairLines } from "./pair.ts";
import { splitText } from "./text.ts";
import { getTokenizer, languageFromPath } from "./tokenize/index.ts";

export { splitText } from "./text.ts";
export { carrier, lineMap, opAt, remapRange } from "./anchors.ts";
export type { Carry, VersionedFile } from "./anchors.ts";
export { getTokenizer, languageFromPath, makeLexer, registerTokenizer } from "./tokenize/index.ts";
export type { Token, TokenKind, Tokenizer } from "./tokenize/index.ts";

export interface DiffOptions {
  /** Language id of a registered tokenizer. Wins over `path`. */
  language?: string;
  /** Used to guess the language when `language` is not given. */
  path?: string;
}

/** Pure: compares two texts and returns the detected operations. */
export function diffFile(before: string, after: string, opts: DiffOptions = {}): DiffResult {
  const language = opts.language ?? (opts.path ? languageFromPath(opts.path) : "generic");
  const tokenizer = getTokenizer(language);
  const a = splitText(before);
  const b = splitText(after);
  const ctx = new LineContext(tokenizer);
  const A = ctx.build(a.lines);
  const B = ctx.build(b.lines);
  const { ops, summary } = assemble(pairLines(ctx, A, B));
  return { language: tokenizer.language, before: a.info, after: b.info, ops, summary };
}
