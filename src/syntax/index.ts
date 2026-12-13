import { Language, Parser } from "web-tree-sitter";
// The runtime and every grammar are imported as files so `bun build --compile` embeds them.
import runtimeWasm from "web-tree-sitter/web-tree-sitter.wasm" with { type: "file" };
import bashWasm from "tree-sitter-bash/tree-sitter-bash.wasm" with { type: "file" };
import cWasm from "tree-sitter-c/tree-sitter-c.wasm" with { type: "file" };
import cppWasm from "tree-sitter-cpp/tree-sitter-cpp.wasm" with { type: "file" };
import goWasm from "tree-sitter-go/tree-sitter-go.wasm" with { type: "file" };
import javaWasm from "tree-sitter-java/tree-sitter-java.wasm" with { type: "file" };
import javascriptWasm from "tree-sitter-javascript/tree-sitter-javascript.wasm" with { type: "file" };
import pythonWasm from "tree-sitter-python/tree-sitter-python.wasm" with { type: "file" };
import rustWasm from "tree-sitter-rust/tree-sitter-rust.wasm" with { type: "file" };
import tsxWasm from "tree-sitter-typescript/tree-sitter-tsx.wasm" with { type: "file" };
import typescriptWasm from "tree-sitter-typescript/tree-sitter-typescript.wasm" with { type: "file" };
import { getTokenizer, languageFromPath, splitText, type TokenizedText } from "../engine/index.ts";
import { tokensFromTree } from "./tokens.ts";

export { tokensFromTree, type SyntaxNode } from "./tokens.ts";

/**
 * Tree-sitter parsing (milestone 6). Loads the runtime and grammars (async, once each), then
 * tokenizes texts synchronously for the engine. Files of other languages, or that fail to parse,
 * fall back to the engine's line tokenizer.
 */

const GRAMMARS = {
  bash: bashWasm,
  c: cWasm,
  cpp: cppWasm,
  go: goWasm,
  java: javaWasm,
  javascript: javascriptWasm,
  python: pythonWasm,
  rust: rustWasm,
  tsx: tsxWasm,
  typescript: typescriptWasm,
} as const;

export type GrammarName = keyof typeof GRAMMARS;

const EXT: Record<string, GrammarName> = {
  sh: "bash", bash: "bash",
  c: "c", h: "c",
  cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp",
  go: "go",
  java: "java",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  py: "python", pyi: "python",
  rs: "rust",
  tsx: "tsx",
  ts: "typescript", mts: "typescript", cts: "typescript",
};

/** The grammar for a file path, if diffeon ships one. */
export function grammarFromPath(path: string): GrammarName | undefined {
  const base = path.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot < 0 ? undefined : EXT[base.slice(dot + 1).toLowerCase()];
}

/** Tokens of both sides of one file, from its grammar. */
export interface FileTokens {
  syntax: GrammarName;
  before: TokenizedText;
  after: TokenizedText;
}

/** A file whose texts take longer than this to parse falls back to the line tokenizer. */
const PARSE_BUDGET_MS = 2000;

let runtime: Promise<void> | null = null;

export class Syntax {
  private readonly languages = new Map<GrammarName, Promise<Language | null>>();
  private readonly ready = new Map<GrammarName, Language>();
  private readonly parser: Parser;

  private constructor(private readonly log: (msg: string) => void) {
    this.parser = new Parser();
  }

  /** Starts the tree-sitter runtime. `log` hears about grammars that fail to load. */
  static async load(log: (msg: string) => void = () => {}): Promise<Syntax> {
    runtime ??= Bun.file(runtimeWasm)
      .arrayBuffer()
      .then((wasmBinary) => Parser.init({ wasmBinary }));
    await runtime;
    return new Syntax(log);
  }

  /** Loads the grammars these paths need. Safe to call again; each grammar loads once. */
  async prepare(paths: Iterable<string>): Promise<void> {
    const names = new Set<GrammarName>();
    for (const p of paths) {
      const g = grammarFromPath(p);
      if (g) names.add(g);
    }
    await Promise.all([...names].map((g) => this.language(g)));
  }

  private language(name: GrammarName): Promise<Language | null> {
    let p = this.languages.get(name);
    if (!p) {
      p = Bun.file(GRAMMARS[name])
        .bytes()
        .then((bytes) => Language.load(bytes))
        .then(
          (lang) => (this.ready.set(name, lang), lang),
          (e: unknown) => (this.log(`syntax: could not load the ${name} grammar (${e instanceof Error ? e.message : String(e)})`), null),
        );
      this.languages.set(name, p);
    }
    return p;
  }

  /**
   * Tokens for both sides of a file, or undefined when its grammar is not loaded (`prepare`), it
   * has none, or parsing failed. Synchronous.
   */
  tokenize(path: string, before: string, after: string): FileTokens | undefined {
    const name = grammarFromPath(path);
    const lang = name && this.ready.get(name);
    if (!name || !lang) return undefined;
    this.parser.setLanguage(lang);
    const fallback = getTokenizer(languageFromPath(path));
    const side = (text: string): TokenizedText | undefined => {
      const lines = splitText(text).lines;
      let tree;
      const deadline = performance.now() + PARSE_BUDGET_MS;
      try {
        // Returning true cancels the parse (the typings say void).
        tree = this.parser.parse(lines.join("\n"), null, { progressCallback: () => performance.now() > deadline });
      } catch {
        return undefined;
      }
      if (!tree) return undefined;
      try {
        return tokensFromTree(lines, tree.rootNode, fallback);
      } finally {
        tree.delete();
      }
    };
    const b = side(before);
    const a = b && side(after);
    return b && a ? { syntax: name, before: b, after: a } : undefined;
  }
}
