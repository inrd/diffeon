import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FileStatus } from "../types/ops.ts";

/** What to compare. `after: null` means the working tree. */
export type ChangeSpec =
  | { kind: "worktree" }
  | { kind: "staged" }
  | { kind: "revs"; before: string; after: string | null; mergeBase?: boolean };

export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: FileStatus;
  before: string;
  after: string;
}

export interface Changeset {
  root: string;
  source: { before: string; after: string };
  files: ChangedFile[];
}

export class GitError extends Error {}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const decoder = new TextDecoder("utf-8");
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };

function git(cwd: string, args: string[]): Uint8Array {
  // No optional locks: reading must never touch the index (watch mode watches it).
  const p = Bun.spawnSync(["git", "-c", "core.quotepath=off", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: GIT_ENV });
  if (p.exitCode !== 0) throw new GitError(decoder.decode(p.stderr).trim() || `git ${args[0]} failed`);
  return p.stdout;
}
const gitText = (cwd: string, args: string[]) => decoder.decode(git(cwd, args));

/** Root of the repository `cwd` is in, or null outside a repository. */
export function repoRoot(cwd: string): string | null {
  try {
    return gitText(cwd, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    return null;
  }
}

/** Parse a range argument list the way `git diff` does: none, "A", "A..B", "A...B" or "A B". */
export function parseRevs(args: string[]): ChangeSpec {
  if (args.length === 0) return { kind: "worktree" };
  if (args.length === 2) return { kind: "revs", before: args[0]!, after: args[1]! };
  if (args.length > 2) throw new GitError(`expected at most two revisions, got ${args.length}`);
  const r = args[0]!;
  const three = r.indexOf("...");
  if (three >= 0) return { kind: "revs", before: r.slice(0, three) || "HEAD", after: r.slice(three + 3) || "HEAD", mergeBase: true };
  const two = r.indexOf("..");
  if (two >= 0) return { kind: "revs", before: r.slice(0, two) || "HEAD", after: r.slice(two + 2) || "HEAD" };
  return { kind: "revs", before: r, after: null };
}

/** Reads the list of changed files and the full before/after contents of each. */
export function readChangeset(cwd: string, spec: ChangeSpec, paths: string[] = []): Changeset {
  let root: string;
  try {
    root = gitText(cwd, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    throw new GitError("not inside a git repository");
  }
  const hasHead = Bun.spawnSync(["git", "rev-parse", "--verify", "-q", "HEAD"], { cwd: root, env: GIT_ENV }).exitCode === 0;
  const head = hasHead ? "HEAD" : EMPTY_TREE;

  let before: string;
  let after: string | null; // null = worktree, ":" = index
  let diffArgs: string[];
  let source: { before: string; after: string };
  switch (spec.kind) {
    case "worktree":
      before = head;
      after = null;
      diffArgs = [head];
      source = { before: hasHead ? "HEAD" : "empty", after: "worktree" };
      break;
    case "staged":
      before = head;
      after = ":";
      diffArgs = ["--cached", head];
      source = { before: hasHead ? "HEAD" : "empty", after: "index" };
      break;
    case "revs": {
      for (const r of [spec.before, spec.after]) {
        if (r === null) continue;
        try {
          gitText(root, ["rev-parse", "--verify", "-q", `${r}^{commit}`]);
        } catch {
          throw new GitError(`unknown revision '${r}'`);
        }
      }
      before = spec.mergeBase ? gitText(root, ["merge-base", spec.before, spec.after ?? "HEAD"]).trim() : spec.before;
      after = spec.after;
      diffArgs = after === null ? [before] : [before, after];
      source = { before: spec.before, after: after ?? "worktree" };
      break;
    }
  }

  const raw = gitText(root, ["diff", "--name-status", "-z", "-M", "--no-ext-diff", ...diffArgs, "--", ...paths]);
  const entries = parseNameStatus(raw);
  if (after === null) {
    const untracked = gitText(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...paths]);
    for (const p of untracked.split("\0")) if (p) entries.push({ status: "added", path: p });
  }

  const readSide = (rev: string | null, path: string): Uint8Array => {
    if (rev === null) return new Uint8Array(readFileSync(join(root, path)));
    return git(root, ["cat-file", "blob", `${rev === ":" ? "" : rev}:${path}`]);
  };

  const files: ChangedFile[] = entries.map((e) => {
    const b = e.status === "added" ? new Uint8Array() : readSide(before, e.oldPath ?? e.path);
    const a = e.status === "deleted" ? new Uint8Array() : readSide(after, e.path);
    const binary = isBinary(b) || isBinary(a);
    const f: ChangedFile = {
      path: e.path,
      status: binary ? "binary" : e.status,
      before: binary ? "" : decoder.decode(b),
      after: binary ? "" : decoder.decode(a),
    };
    if (e.oldPath !== undefined) f.oldPath = e.oldPath;
    return f;
  });
  files.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  return { root, source, files };
}

interface Entry {
  status: Exclude<FileStatus, "binary">;
  path: string;
  oldPath?: string;
}

function parseNameStatus(raw: string): Entry[] {
  const parts = raw.split("\0");
  const out: Entry[] = [];
  for (let k = 0; k < parts.length; ) {
    const code = parts[k++];
    if (!code) continue;
    const letter = code[0];
    if (letter === "R" || letter === "C") {
      const oldPath = parts[k++]!;
      const path = parts[k++]!;
      out.push(letter === "R" ? { status: "renamed", path, oldPath } : { status: "added", path });
    } else {
      const path = parts[k++]!;
      out.push({ status: letter === "A" ? "added" : letter === "D" ? "deleted" : "modified", path });
    }
  }
  return out;
}

function isBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}
