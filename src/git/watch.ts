import { watch, type FSWatcher } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Watch-mode timing. Changes are batched: a burst is handled once it has been quiet for `quietMs`, and at most `maxWaitMs` after its first change. */
export const WATCH = {
  quietMs: 150,
  maxWaitMs: 1000,
  /** Above this many changed paths in one burst, skip the .gitignore check and just recompute. */
  maxCheckedPaths: 2000,
} as const;

export interface WatchOptions {
  root: string;
  /** Compare against the index only: changes in the working tree alone don't matter. */
  staged: boolean;
  /** Called (synchronously) once per burst of changes that can affect the changeset. */
  onChange: () => void;
  log?: (message: string) => void;
}

export interface RepoWatcher {
  close(): void;
}

/**
 * Watches a repository for changes that can change a worktree or index changeset, using
 * `fs.watch` (recursive; FSEvents on macOS, inotify on Linux). Relevant changes:
 * - any file in the working tree that git does not ignore (`git check-ignore`, so `.gitignore`,
 *   `.git/info/exclude` and the global excludes all count; tracked files always count); new files
 *   and directories are covered by the recursive watch;
 * - in the git directory, only `index`, `HEAD`, `packed-refs` and `refs/**`: what the compared
 *   revisions and the index are made of. Objects, logs, lock files and the rest are ignored.
 * In `staged` mode working-tree changes are ignored: only the index and refs matter.
 *
 * Whether a burst really changed the changeset is the caller's call (recompute and compare).
 */
export function watchRepo(opts: WatchOptions): RepoWatcher {
  const root = resolve(opts.root);
  const gitDir = gitPath(root, "--absolute-git-dir");
  const commonDir = gitPath(root, "--git-common-dir");
  const gitDirs = [...new Set([gitDir, commonDir])];
  const watchers: FSWatcher[] = [];
  const log = opts.log ?? (() => {});

  let pendingWork: string[] = [];
  let pendingGit = false;
  let first = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const flush = () => {
    timer = null;
    first = 0;
    const work = [...new Set(pendingWork)];
    const git = pendingGit;
    pendingWork = [];
    pendingGit = false;
    if (closed) return;
    if (!git && work.length && work.length <= WATCH.maxCheckedPaths && allIgnored(root, work)) return;
    if (!git && !work.length) return;
    opts.onChange();
  };

  const schedule = () => {
    const now = Date.now();
    if (!first) first = now;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, Math.max(0, Math.min(WATCH.quietMs, first + WATCH.maxWaitMs - now)));
  };

  /** One fs event, as an absolute path (or the watched directory itself when no name was given). */
  const seen = (abs: string) => {
    for (const d of gitDirs) {
      const rel = inside(d, abs);
      if (rel === null) continue;
      if (rel === "" || isGitInput(rel)) {
        pendingGit = true;
        schedule();
      }
      return;
    }
    if (opts.staged) return;
    const rel = inside(root, abs);
    if (rel === null) return;
    // A nested repository's own internals (a submodule's .git) never change this changeset.
    if (rel.split(/[\\/]/).includes(".git")) return;
    pendingWork.push(rel === "" ? "." : rel.split(sep).join("/"));
    schedule();
  };

  const add = (dir: string, recursive: boolean) => {
    try {
      const w = watch(dir, { recursive }, (_event, name) => seen(name ? join(dir, String(name)) : dir));
      w.on("error", (e) => log(`watch: ${dir}: ${e.message}`));
      watchers.push(w);
    } catch (e) {
      throw new Error(`cannot watch ${dir}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  add(root, true);
  // A linked worktree or a separate git dir lives outside the working tree: watch it too.
  if (inside(root, gitDir) === null) add(gitDir, false);
  if (commonDir !== gitDir && inside(root, commonDir) === null) add(commonDir, true);

  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      for (const w of watchers) w.close();
    },
  };
}

/** Paths in the git directory that the compared revisions or the index are read from. */
function isGitInput(rel: string): boolean {
  const p = rel.split(sep).join("/");
  if (p.endsWith(".lock")) return false;
  return p === "index" || p === "HEAD" || p === "packed-refs" || p === "refs" || p.startsWith("refs/");
}

/** `abs` relative to `dir`, or null when it is outside it. */
function inside(dir: string, abs: string): string | null {
  const rel = relative(dir, abs);
  if (rel === "") return "";
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel;
}

function gitPath(root: string, flag: string): string {
  const p = Bun.spawnSync(["git", "rev-parse", flag], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git rev-parse ${flag} failed: ${p.stderr.toString().trim()}`);
  return resolve(root, p.stdout.toString().trim());
}

/** Whether git ignores every one of these working-tree paths. Tracked files are never ignored. */
function allIgnored(root: string, paths: string[]): boolean {
  const p = Bun.spawnSync(["git", "check-ignore", "-z", "--stdin"], {
    cwd: root,
    stdin: new TextEncoder().encode(paths.join("\0") + "\0"),
    stdout: "pipe",
    stderr: "pipe",
  });
  // 0: some are ignored; 1: none is; anything else: can't tell, so treat the burst as relevant.
  if (p.exitCode !== 0) return false;
  const ignored = new Set(p.stdout.toString().split("\0").filter(Boolean));
  return paths.every((x) => ignored.has(x));
}
