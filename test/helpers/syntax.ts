import { diffFile, type Token } from "../../src/engine/index.ts";
import { Syntax } from "../../src/syntax/index.ts";
import type { DiffResult } from "../../src/types/ops.ts";

/** One tree-sitter runtime for the whole test run, with every grammar loaded. */
export const syntax = await Syntax.load((m) => {
  throw new Error(m);
});
await syntax.prepare(["a.sh", "a.c", "a.cpp", "a.go", "a.java", "a.js", "a.py", "a.rs", "a.tsx", "a.ts"]);

export interface Diffed {
  diff: DiffResult;
  /** The syntax tokens the diff used, for `planMorph`. Undefined on the line-tokenizer path. */
  tokens: { before: Token[][]; after: Token[][] } | undefined;
}

/** Diffs as the CLI does: syntax tokens when the path has a grammar (`mode: "lines"` never). */
export function diffAs(before: string, after: string, path: string, mode: "syntax" | "lines" = "syntax"): Diffed {
  const t = mode === "syntax" ? syntax.tokenize(path, before, after) : undefined;
  if (!t) return { diff: diffFile(before, after, { path }), tokens: undefined };
  return { diff: diffFile(before, after, { path, tokens: t, syntax: t.syntax }), tokens: { before: t.before.lines, after: t.after.lines } };
}

export const MODES = ["syntax", "lines"] as const;
