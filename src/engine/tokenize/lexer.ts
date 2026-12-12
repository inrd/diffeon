import type { Token, TokenKind, Tokenizer } from "./types.ts";

export interface LexerSpec {
  language: string;
  lineComments?: string[];
  blockComment?: [string, string];
  /** Quote characters that open a string. Triple-quoted forms are handled for " and '. */
  quotes?: string[];
  keywords?: Iterable<string>;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const OPERATORS = String.raw`::|->|=>|[-+*/%&|^]=|\+\+|--|\*\*|\?\?|\?\.|&&|\|\||<<|>>|[<>=!]==?`;

/** Builds a regex-driven tokenizer from a small spec. Used for every built-in language. */
export function makeLexer(spec: LexerSpec): Tokenizer {
  const parts: Array<[TokenKind, string]> = [];
  if (spec.blockComment) {
    const [open, close] = spec.blockComment;
    parts.push(["comment", `${esc(open)}[\\s\\S]*?(?:${esc(close)}|$)`]);
  }
  for (const c of spec.lineComments ?? []) parts.push(["comment", `${esc(c)}.*`]);
  for (const q of spec.quotes ?? []) {
    const e = esc(q);
    if (q === '"' || q === "'") parts.push(["string", `${e}${e}${e}[\\s\\S]*?(?:${e}${e}${e}|$)`]);
    parts.push(["string", `${e}(?:\\\\.|[^\\\\${e}])*(?:${e}|$)`]);
  }
  parts.push(["number", String.raw`\d[\w.]*|\.\d[\w]*`]);
  parts.push(["identifier", String.raw`[\p{L}_$][\p{L}\p{N}_$]*`]);
  parts.push(["punct", `${OPERATORS}|\\S`]);

  const re = new RegExp(parts.map(([, p]) => `(${p})`).join("|"), "gu");
  const kinds = parts.map(([k]) => k);
  const keywords = new Set(spec.keywords ?? []);

  return {
    language: spec.language,
    tokenize(line: string): Token[] {
      const out: Token[] = [];
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line))) {
        let g = 1;
        while (m[g] === undefined) g++;
        let kind = kinds[g - 1]!;
        if (kind === "identifier" && keywords.has(m[0])) kind = "keyword";
        out.push({ text: m[0], col: m.index, kind });
      }
      return out;
    },
  };
}
