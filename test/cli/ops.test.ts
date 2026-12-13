import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../../src/cli/exit-codes.ts";
import type { OpsDocument } from "../../src/types/ops.ts";

const MAIN = join(import.meta.dir, "..", "..", "src", "cli", "main.ts");
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
};

function sh(cwd: string, ...cmd: string[]): string {
  const p = Bun.spawnSync(cmd, { cwd, env: ENV });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
}

function diffeon(cwd: string, ...args: string[]) {
  const p = Bun.spawnSync(["bun", "run", MAIN, ...args], { cwd, env: ENV });
  return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

const fixture = (name: string, side: "before" | "after", ext = "ts") =>
  readFileSync(join(import.meta.dir, "..", "fixtures", name, `${side}.${ext}`), "utf8");

let repo: string;
let empty: string;
let plain: string;

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "diffeon-test-"));
  sh(repo, "git", "init", "-q", "-b", "main");
  writeFileSync(join(repo, "move.ts"), fixture("pure-move", "before"));
  writeFileSync(join(repo, "gone.ts"), "export const x = 1;\n");
  writeFileSync(join(repo, "old-name.ts"), fixture("pure-move", "before"));
  writeFileSync(join(repo, "counter.ts"), fixture("rename-many", "before"));
  writeFileSync(join(repo, "image.bin"), new Uint8Array([0, 1, 2, 3]));
  sh(repo, "git", "add", "-A");
  sh(repo, "git", "commit", "-qm", "first");
  sh(repo, "git", "tag", "first");

  // Second commit: a file rename (git mv) with a small edit, an identifier rename, a binary change.
  sh(repo, "git", "mv", "old-name.ts", "new-name.ts");
  writeFileSync(join(repo, "new-name.ts"), fixture("pure-move", "before") + "export const extra = 1;\n");
  writeFileSync(join(repo, "counter.ts"), fixture("rename-many", "after"));
  writeFileSync(join(repo, "image.bin"), new Uint8Array([0, 9, 9, 9]));
  sh(repo, "git", "add", "-A");
  sh(repo, "git", "commit", "-qm", "second");

  // Working tree: a staged move, an unstaged delete, an untracked file.
  writeFileSync(join(repo, "move.ts"), fixture("pure-move", "after"));
  sh(repo, "git", "add", "move.ts");
  unlinkSync(join(repo, "gone.ts"));
  writeFileSync(join(repo, "fresh.py"), "print('hi')\n");

  empty = mkdtempSync(join(tmpdir(), "diffeon-empty-"));
  sh(empty, "git", "init", "-q");
  writeFileSync(join(empty, "a.txt"), "hello\n");

  plain = mkdtempSync(join(tmpdir(), "diffeon-plain-"));
});

afterAll(() => {
  for (const d of [repo, empty, plain]) rmSync(d, { recursive: true, force: true });
});

const parse = (stdout: string) => JSON.parse(stdout) as OpsDocument;

describe("diffeon ops --json", () => {
  test("default: working tree vs HEAD, untracked files included", () => {
    const r = diffeon(repo, "ops", "--json");
    expect(r.code).toBe(ExitCode.Ok);
    expect(r.stderr).toBe("");
    const doc = parse(r.stdout);
    expect(doc.version).toBe(1);
    expect(doc.source).toEqual({ before: "HEAD", after: "worktree" });
    expect(doc.files.map((f) => [f.path, f.status])).toEqual([
      ["fresh.py", "added"],
      ["gone.ts", "deleted"],
      ["move.ts", "modified"],
    ]);
    const move = doc.files.find((f) => f.path === "move.ts")!;
    expect(move.ops.some((o) => o.kind === "move" && o.pure)).toBe(true);
    expect(doc.files.find((f) => f.path === "fresh.py")!.language).toBe("python");
    expect(doc.files.map((f) => f.syntax)).toEqual(["python", "typescript", "typescript"]);
  });

  test("--staged: index vs HEAD", () => {
    const doc = parse(diffeon(repo, "ops", "--staged", "--json").stdout);
    expect(doc.source).toEqual({ before: "HEAD", after: "index" });
    expect(doc.files.map((f) => f.path)).toEqual(["move.ts"]);
  });

  test("revision range: file rename, identifier rename, binary", () => {
    for (const args of [["first..HEAD"], ["first", "HEAD"]]) {
      const doc = parse(diffeon(repo, "ops", ...args, "--json").stdout);
      expect(doc.files.map((f) => [f.path, f.status, f.oldPath ?? null])).toEqual([
        ["counter.ts", "modified", null],
        ["image.bin", "binary", null],
        ["new-name.ts", "renamed", "old-name.ts"],
      ]);
      const [counter, image, renamed] = doc.files;
      expect(counter!.ops.some((o) => o.kind === "rename" && o.from === "count" && o.to === "tally")).toBe(true);
      expect(image!.ops).toEqual([]);
      expect(image!.syntax).toBeUndefined();
      expect(renamed!.ops.filter((o) => o.kind !== "same").map((o) => o.kind)).toEqual(["insert"]);
    }
  });

  test("output larger than a pipe buffer arrives whole", () => {
    const big = mkdtempSync(join(tmpdir(), "diffeon-big-"));
    try {
      sh(big, "git", "init", "-q");
      const lines = (tag: string) => Array.from({ length: 3000 }, (_, k) => `const v${k} = compute(${k}, "${tag}");`).join("\n") + "\n";
      writeFileSync(join(big, "big.ts"), lines("a"));
      sh(big, "git", "add", "-A");
      sh(big, "git", "commit", "-qm", "big");
      writeFileSync(join(big, "big.ts"), lines("b"));
      const r = diffeon(big, "ops", "--json");
      expect(r.stdout.length).toBeGreaterThan(256 * 1024);
      expect(parse(r.stdout).files[0]!.path).toBe("big.ts");
    } finally {
      rmSync(big, { recursive: true, force: true });
    }
  });

  test("path filter after --", () => {
    const doc = parse(diffeon(repo, "ops", "--json", "--", "gone.ts").stdout);
    expect(doc.files.map((f) => f.path)).toEqual(["gone.ts"]);
  });

  test("repository without commits compares against an empty tree", () => {
    const doc = parse(diffeon(empty, "ops", "--json").stdout);
    expect(doc.source.before).toBe("empty");
    expect(doc.files.map((f) => [f.path, f.status])).toEqual([["a.txt", "added"]]);
  });

  test("human summary without --json", () => {
    const r = diffeon(repo, "ops");
    expect(r.code).toBe(ExitCode.Ok);
    expect(r.stdout).toContain("move.ts  [modified]  1 move");
  });
});

describe("errors", () => {
  test("not a git repository: exit 3, JSON error", () => {
    const r = diffeon(plain, "ops", "--json");
    expect(r.code).toBe(ExitCode.Git);
    expect(JSON.parse(r.stdout).error.code).toBe("git");
    expect(r.stderr).toContain("not inside a git repository");
  });

  test("unknown revision: exit 3", () => {
    const r = diffeon(repo, "ops", "nope..HEAD", "--json");
    expect(r.code).toBe(ExitCode.Git);
    expect(JSON.parse(r.stdout).error.message).toBe("unknown revision 'nope'");
  });

  test("unknown option: exit 2", () => {
    const r = diffeon(repo, "ops", "--bogus", "--json");
    expect(r.code).toBe(ExitCode.Usage);
    expect(JSON.parse(r.stdout).error.code).toBe("usage");
  });

  test("--staged with a revision: exit 2", () => {
    expect(diffeon(repo, "ops", "--staged", "HEAD").code).toBe(ExitCode.Usage);
  });

  test("--version prints JSON", () => {
    const r = diffeon(repo, "--version");
    expect(r.code).toBe(ExitCode.Ok);
    expect(JSON.parse(r.stdout)).toEqual({ version: 1, diffeon: "0.0.0" });
  });
});
