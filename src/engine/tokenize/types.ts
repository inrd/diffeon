export type TokenKind = "keyword" | "identifier" | "number" | "string" | "comment" | "punct";

export interface Token {
  text: string;
  /** 0-based character offset in the line. */
  col: number;
  kind: TokenKind;
}

/**
 * Splits one line into tokens. Whitespace is never a token, and every other character belongs to
 * exactly one token. Line-based on purpose: multi-line strings and comments are a v2 (tree-sitter)
 * concern.
 */
export interface Tokenizer {
  readonly language: string;
  tokenize(line: string): Token[];
}
