import { diffFile } from "../../engine/index.ts";
import { readChangeset, parseRevs, GitError, type ChangeSpec, type Changeset } from "../../git/changeset.ts";
import type { FileOps, OpsDocument, OpKind } from "../../types/ops.ts";
import { OP_KINDS } from "../../types/ops.ts";
import { FORMAT_VERSION } from "../../types/version.ts";
import { parseArgs, UsageError } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, printJson } from "../io.ts";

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

export function computeOps(cwd: string, spec: ChangeSpec, paths: string[]): OpsDocument {
  return opsOf(readChangeset(cwd, spec, paths));
}

/** Ops for an already-read changeset; `files[i]` belongs to `cs.files[i]`. */
export function opsOf(cs: Changeset): OpsDocument {
  const files: FileOps[] = cs.files.map((f) => {
    const result =
      f.status === "binary"
        ? diffFile("", "", { language: "generic" })
        : diffFile(f.before, f.after, { path: f.path });
    const out: FileOps = { path: f.path, status: f.status, ...result };
    if (f.oldPath !== undefined) out.oldPath = f.oldPath;
    return out;
  });
  return { version: FORMAT_VERSION, source: cs.source, files };
}

export function opsCommand(argv: string[], cwd: string): number {
  let json = argv.includes("--json");
  try {
    const args = parseArgs(argv, { flags: ["json", "staged", "worktree"] });
    json = args.flags.has("json");
    const doc = computeOps(cwd, specFromArgs(args.positionals, args.flags), args.rest);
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
