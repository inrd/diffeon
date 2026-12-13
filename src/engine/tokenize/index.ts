import { makeLexer } from "./lexer.ts";
import type { Tokenizer } from "./types.ts";

export type { Token, TokenKind, Tokenizer, TokenizedText } from "./types.ts";
export { isWord } from "./types.ts";
export { makeLexer, type LexerSpec } from "./lexer.ts";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

const C_KW = words(`auto bool break case char class const constexpr continue default delete do double else
  enum explicit extern false float for friend goto if inline int long namespace new noexcept nullptr
  operator private protected public return short signed sizeof static struct switch template this
  throw true try typedef typename union unsigned using virtual void volatile while include define
  size_t override final`);
const JS_KW = words(`as async await break case catch class const continue debugger default delete do else
  enum export extends false finally for from function if implements import in instanceof interface let
  new null of private protected public readonly return static super switch this throw true try type
  typeof undefined var void while with yield keyof declare abstract namespace`);
const GO_KW = words(`break case chan const continue default defer else fallthrough for func go goto if
  import interface map package range return select struct switch type var nil true false`);
const RUST_KW = words(`as async await break const continue crate dyn else enum extern false fn for if impl in
  let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use
  where while`);
const PY_KW = words(`and as assert async await break class continue def del elif else except False finally
  for from global if import in is lambda None nonlocal not or pass raise return True try while with yield`);
const SH_KW = words(`if then else elif fi case esac for while until do done in function return local export`);

const registry = new Map<string, Tokenizer>();

/** Register (or replace) a tokenizer. Lets callers plug in languages without touching the engine. */
export function registerTokenizer(t: Tokenizer): void {
  registry.set(t.language, t);
}

registerTokenizer(makeLexer({ language: "generic", quotes: ['"', "'"] }));
registerTokenizer(makeLexer({ language: "c", lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'"], keywords: C_KW }));
registerTokenizer(makeLexer({ language: "javascript", lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'", "`"], keywords: JS_KW }));
registerTokenizer(makeLexer({ language: "go", lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"', "'", "`"], keywords: GO_KW }));
registerTokenizer(makeLexer({ language: "rust", lineComments: ["//"], blockComment: ["/*", "*/"], quotes: ['"'], keywords: RUST_KW }));
registerTokenizer(makeLexer({ language: "python", lineComments: ["#"], quotes: ['"', "'"], keywords: PY_KW }));
registerTokenizer(makeLexer({ language: "shell", lineComments: ["#"], quotes: ['"', "'"], keywords: SH_KW }));

const EXT: Record<string, string> = {
  c: "c", h: "c", cc: "c", cpp: "c", cxx: "c", hpp: "c", hh: "c", m: "c", mm: "c", java: "c", cs: "c",
  kt: "c", kts: "c", swift: "c", scala: "c", dart: "c", php: "c",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "javascript", mts: "javascript", cts: "javascript", tsx: "javascript",
  go: "go", rs: "rust",
  py: "python", pyi: "python", rb: "python", pl: "python", r: "python", toml: "python", yaml: "python", yml: "python",
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell",
};

/** Guess the language from a file path. Unknown extensions get the generic tokenizer. */
export function languageFromPath(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? "";
  if (base === "Makefile" || base === "Dockerfile") return "shell";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return "generic";
  return EXT[base.slice(dot + 1).toLowerCase()] ?? "generic";
}

export function getTokenizer(language: string | undefined): Tokenizer {
  return (language && registry.get(language)) || registry.get("generic")!;
}
