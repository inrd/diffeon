export type TokenKind = "keyword" | "identifier" | "number" | "string" | "comment" | "punct";

export interface Token {
  text: string;
  /** 0-based character offset in the line. */
  col: number;
  kind: TokenKind;
}

/**
 * Splits one line into tokens. Whitespace is never a token, and every other character belongs to
 * exactly one token. Line-based: a multi-line string or comment is not seen as one. This is the
 * fallback when no syntax tree is available (see `TokenizedText`).
 */
export interface Tokenizer {
  readonly language: string;
  tokenize(line: string): Token[];
}

/**
 * The tokens of a whole text, one array per line (as `splitText` splits it), computed from a
 * syntax tree by the caller. Same rule as `Tokenizer`: whitespace is never a token, every other
 * character is in exactly one token, and no token crosses a line end. Words inside comments and
 * strings are tokens of their own (kind `comment` / `string`), so a rename there is seen.
 */
export interface TokenizedText {
  lines: Token[][];
  /**
   * Block structure, when known: `closes[i]` is the 0-based line holding the opening bracket of
   * the block whose closing bracket is on line `i`, or -1. Lets a lone `}` follow its block.
   */
  closes?: Int32Array;
}

/** A word token: an identifier, or a word inside a comment or string. Swaps happen between words. */
export function isWord(t: Token): boolean {
  if (t.kind === "identifier") return true;
  return (t.kind === "comment" || t.kind === "string") && WORD.test(t.text);
}

const WORD = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
