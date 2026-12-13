import { diffFile } from "../../engine/index.ts";
import { Syntax, type FileTokens } from "../../syntax/index.ts";
import { readChangeset, parseRevs, GitError, type ChangeSpec, type Changeset } from "../../git/changeset.ts";
import type { FileOps, OpsDocument, OpKind } from "../../types/ops.ts";
import { OP_KINDS } from "../../types/ops.ts";
import { FORMAT_VERSION } from "../../types/version.ts";
import { parseArgs, UsageError } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";

export const OPS_HELP = `usage: diffeon ops [<rev> | <rev>..<rev> | <rev>...<rev> | <rev> <rev> | --staged | --worktree] [--json] [-- <path>...]`;

/** Shared by commands that read a changeset: turns CLI arguments into a ChangeSpec. */
export function specFromArgs(positionals: string[], flags: Set<string>): ChangeSpec {
  const staged = flags.has("staged");
  const worktree = flags.has("worktree");
  if (staged && worktree) throw new UsageError("--staged and --worktree are mutually exclusive");
  if ((staged || worktree) && positionals.length) throw new UsageError("revisions cannot be combined with --staged or --worktree");
  if (staged) return { kind: "staged" };
  return parseRevs(positionals);
}

export async function computeOps(cwd: string, spec: ChangeSpec, paths: string[]): Promise<OpsDocument> {
  const cs = readChangeset(cwd, spec, paths);
  return opsOf(cs, await syntaxFor(cs));
}

/** The tree-sitter runtime with the grammars `cs` needs, or null if it can't start. */
export async function syntaxFor(cs: Changeset, syntax?: Syntax | null): Promise<Syntax | null> {
  try {
    syntax ??= await Syntax.load(log);
    await syntax.prepare(cs.files.filter((f) => f.status !== "binary").map((f) => f.path));
    return syntax;
  } catch (e) {
    log(`syntax: tree-sitter unavailable, using line tokens (${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
}

/** Ops for an already-read changeset; `files[i]` belongs to `cs.files[i]`. */
export function opsOf(cs: Changeset, syntax: Syntax | null = null): OpsDocument {
  return analyze(cs, syntax).doc;
}

/** Ops, plus the syntax tokens each file was compared with (undefined for line tokens). */
export function analyze(cs: Changeset, syntax: Syntax | null): { doc: OpsDocument; tokens: Array<FileTokens | undefined> } {
  const tokens: Array<FileTokens | undefined> = [];
  const files: FileOps[] = cs.files.map((f) => {
    const t = f.status === "binary" ? undefined : syntax?.tokenize(f.path, f.before, f.after);
    tokens.push(t);
    const result =
      f.status === "binary"
        ? diffFile("", "", { language: "generic" })
        : diffFile(f.before, f.after, t ? { path: f.path, tokens: t, syntax: t.syntax } : { path: f.path });
    const out: FileOps = { path: f.path, status: f.status, ...result };
    if (f.oldPath !== undefined) out.oldPath = f.oldPath;
    return out;
  });
  return { doc: { version: FORMAT_VERSION, source: cs.source, files }, tokens };
}

export async function opsCommand(argv: string[], cwd: string): Promise<number> {
  let json = argv.includes("--json");
  try {
    const args = parseArgs(argv, { flags: ["json", "staged", "worktree"] });
    json = args.flags.has("json");
    const doc = await computeOps(cwd, specFromArgs(args.positionals, args.flags), args.rest);
    if (json) printJson(doc);
    else process.stdout.write(humanSummary(doc));
    return ExitCode.Ok;
  } catch (e) {
    if (e instanceof UsageError) {
      fail("usage", `${e.message}\n${OPS_HELP}`, json);
      return ExitCode.Usage;
    }
    if (e instanceof GitError) {
      fail("git", e.message, json);
      return ExitCode.Git;
    }
    throw e;
  }
}

function humanSummary(doc: OpsDocument): string {
  if (!doc.files.length) return `no changes (${doc.source.before} → ${doc.source.after})\n`;
  const lines = doc.files.map((f) => {
    const kinds = OP_KINDS.filter((k: OpKind) => k !== "same" && f.summary.ops[k] > 0).map((k) => `${f.summary.ops[k]} ${k}`);
    const s = f.summary;
    return `${f.path}  [${f.status}]  ${kinds.join(", ") || "no changes"}  ` +
      `(really changed -${s.changedLines.deleted} +${s.changedLines.inserted}; classic diff -${s.classic.deleted} +${s.classic.added})`;
  });
  return lines.join("\n") + "\n";
}
