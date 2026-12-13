import type { Token, TokenKind, TokenizedText, Tokenizer } from "../engine/index.ts";

/**
 * The part of a tree-sitter node this module reads. Matches web-tree-sitter's `Node`; tests can
 * pass plain objects. Indices are UTF-16 offsets into the parsed text, as JS strings count them.
 */
export interface SyntaxNode {
  readonly type: string;
  readonly isNamed: boolean;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly childCount: number;
  child(index: number): SyntaxNode | null;
}

type Context = "code" | "string";

/** A comment node: the whole node is comment prose, whatever it contains (doc markers...). */
const COMMENT = /comment/;
/** A string-like node: its text outside code children is string prose. */
const STRING = /string|char_literal|heredoc|template_chars|^character$|^rune_literal$|^jsx_text$/;
/** Code inside a string: `${x}`, `{x}` in an f-string, `$x` / `$(cmd)` in a shell string. */
const CODE_IN_STRING = /substitution|interpolation|expansion/;
/** Named string leaves that hold the text itself (not a delimiter or escape). */
const STRING_TEXT = /fragment|content|text|chars|body|^string$|literal$|^raw_string$/;
const NUMBER = /number|integer|float|imaginary|^int_literal$|^decimal/;
const IDENT = /identifier|^name$|^word$|^variable_name$|^field$|^label$/;
const TYPE_KEYWORD = /^(primitive_type|predefined_type|integral_type|floating_point_type|boolean_type|void_type|sized_type_specifier|mutable_specifier)$/;
const KEYWORD_TEXT = /^[A-Za-z_]\w*$/;
/** Words in prose; anything else non-blank is one character per token. */
const PROSE = /[\p{L}\p{N}_$]+|\S/gu;
const CHUNK = /\S+/g;

const OPENERS: Record<string, string> = { "{": "}", "(": ")", "[": "]" };

/**
 * Pure: the tokens of `lines` from the syntax tree of `lines.join("\n")`.
 *
 * - Code leaves are one token each, kind from the node type (keyword, identifier, number, punct).
 * - Comments and the text of strings are split into words and single characters of kind
 *   `comment` / `string`, line by line, so a renamed word in a comment, a docstring or a template
 *   string is a swap like any identifier. Code inside a string (`${x}`) is code.
 * - Text no leaf covers (error recovery, grammars that leave a node's text unsplit) goes through
 *   `fallback`, the line tokenizer, or is string / comment prose when it sits inside one.
 * - `closes` records, for each line that starts with a closing bracket, the line of its opener.
 */
export function tokensFromTree(lines: string[], root: SyntaxNode, fallback: Tokenizer): TokenizedText {
  const text = lines.join("\n");
  const starts = new Int32Array(lines.length);
  for (let i = 1; i < lines.length; i++) starts[i] = starts[i - 1]! + lines[i - 1]!.length + 1;
  const out: Token[][] = lines.map(() => []);
  const closes = new Int32Array(lines.length).fill(-1);

  const rowOf = (index: number): number => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  /** Emits [start, end) cut at line ends. `mode` says how a piece of one line becomes tokens. */
  const emit = (start: number, end: number, kind: TokenKind, mode: "atom" | "prose" | "lex") => {
    if (end <= start) return;
    for (let row = rowOf(start); row < lines.length && starts[row]! < end; row++) {
      const line = lines[row]!;
      const from = Math.max(start - starts[row]!, 0);
      const to = Math.min(end - starts[row]!, line.length);
      if (to <= from) continue;
      const piece = line.slice(from, to);
      const toks = out[row]!;
      if (mode === "lex") {
        for (const t of fallback.tokenize(piece)) toks.push({ text: t.text, col: from + t.col, kind: t.kind });
      } else if (mode === "atom" && !/\s/.test(piece)) {
        toks.push({ text: piece, col: from, kind });
      } else {
        const re = mode === "prose" ? PROSE : CHUNK;
        re.lastIndex = 0;
        for (let m = re.exec(piece); m; m = re.exec(piece)) toks.push({ text: m[0], col: from + m.index, kind });
      }
    }
  };

  const gap = (start: number, end: number, ctx: Context) => {
    if (end <= start || !/\S/.test(text.slice(start, end))) return;
    if (ctx === "string") emit(start, end, "string", "prose");
    else emit(start, end, "punct", "lex");
  };

  const leaf = (n: SyntaxNode, ctx: Context) => {
    const t = n.type;
    const s = text.slice(n.startIndex, n.endIndex);
    // An anonymous node named after its own text is a keyword (`const`, or `string` in a TS type).
    if (!n.isNamed && t === s && KEYWORD_TEXT.test(s)) return emit(n.startIndex, n.endIndex, ctx === "string" ? "string" : "keyword", "atom");
    if (ctx === "string" || STRING.test(t)) {
      emit(n.startIndex, n.endIndex, "string", n.isNamed && STRING_TEXT.test(t) && !/escape/.test(t) ? "prose" : "atom");
      return;
    }
    let kind: TokenKind = "punct";
    if (NUMBER.test(t)) kind = "number";
    else if (TYPE_KEYWORD.test(t) || (t === s && KEYWORD_TEXT.test(s))) kind = "keyword"; // `true`, `self`, `int`
    else if (IDENT.test(t) || (n.isNamed && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(s))) kind = "identifier";
    emit(n.startIndex, n.endIndex, kind, "atom");
  };

  const visit = (n: SyntaxNode, ctx: Context) => {
    if (n.endIndex <= n.startIndex) return;
    if (COMMENT.test(n.type)) return emit(n.startIndex, n.endIndex, "comment", "prose");
    const count = n.childCount;
    if (count === 0) return leaf(n, ctx);
    const inner: Context = CODE_IN_STRING.test(n.type) ? "code" : STRING.test(n.type) ? "string" : ctx;
    let pos = n.startIndex;
    let first: SyntaxNode | null = null;
    let last: SyntaxNode | null = null;
    for (let i = 0; i < count; i++) {
      const c = n.child(i);
      if (!c) continue;
      first ??= c;
      last = c;
      gap(pos, c.startIndex, inner);
      visit(c, inner);
      pos = Math.max(pos, c.endIndex);
    }
    gap(pos, n.endIndex, inner);
    if (inner === "code" && first && last && first !== last && !first.isNamed && !last.isNamed && OPENERS[first.type] === last.type) {
      const open = rowOf(first.startIndex);
      const close = rowOf(last.startIndex);
      // Only a line that starts with the bracket closes the block (`});` closes the `{`).
      if (close > open && closes[close] === -1 && lines[close]!.slice(0, last.startIndex - starts[close]!).trim() === "") closes[close] = open;
    }
  };

  gap(0, root.startIndex, "code");
  visit(root, "code");
  gap(Math.max(root.endIndex, 0), text.length, "code");
  return { lines: out, closes };
}
