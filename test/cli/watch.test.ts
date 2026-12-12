import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../../src/cli/exit-codes.ts";
import type { ChangesetMessage, LaunchResult, NotesMessage, ServerMessage } from "../../src/types/session.ts";

const MAIN = join(import.meta.dir, "..", "..", "src", "cli", "main.ts");

let repo: string;
let state: string;
let env: Record<string, string | undefined>;

function sh(cwd: string, ...cmd: string[]): void {
  const p = Bun.spawnSync(cmd, { cwd, env });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "diffeon-watch-"));
  state = mkdtempSync(join(tmpdir(), "diffeon-state-"));
  env = {
    ...process.env,
    DIFFEON_STATE_DIR: state,
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  sh(repo, "git", "init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), "build/\n");
  writeFileSync(join(repo, "a.ts"), "export const a = 1;\nexport const b = 2;\n");
  sh(repo, "git", "add", "-A");
  sh(repo, "git", "commit", "-qm", "first");
});

afterAll(() => {
  for (const d of [repo, state]) rmSync(d, { recursive: true, force: true });
});

/** Starts `diffeon --watch` and connects to its socket; `next(type)` waits for the next message of that type. */
async function watchSession(...args: string[]) {
  const p = Bun.spawn(["bun", "run", MAIN, "--no-open", "--watch", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
  const reader = p.stdout.getReader();
  let out = "";
  while (!out.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("diffeon exited");
    out += new TextDecoder().decode(value);
  }
  const launch = JSON.parse(out.split("\n")[0]!) as LaunchResult;
  const queue: ServerMessage[] = [];
  let wake: (() => void) | null = null;
  const ws = new WebSocket(`ws://${new URL(launch.url).host}/ws?session=${launch.session}`);
  ws.onmessage = (e) => {
    queue.push(JSON.parse(String(e.data)) as ServerMessage);
    wake?.();
  };
  async function next<T extends ServerMessage["type"]>(type: T, ms = 5000): Promise<Extract<ServerMessage, { type: T }> | null> {
    const end = Date.now() + ms;
    for (;;) {
      const i = queue.findIndex((m) => m.type === type);
      if (i >= 0) return queue.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
      const left = end - Date.now();
      if (left <= 0) return null;
      await Promise.race([new Promise<void>((r) => (wake = r)), Bun.sleep(left)]);
    }
  }
  const stop = async () => {
    ws.close();
    p.kill("SIGINT");
    return p.exited;
  };
  return { launch, next, stop };
}

describe("diffeon --watch", () => {
  test("pushes edits, new files and index changes; ignores .gitignored files", async () => {
    const s = await watchSession();
    try {
      const first = (await s.next("changeset"))!;
      expect(first.watching).toBe(true);
      expect(first.files).toEqual([]);

      writeFileSync(join(repo, "a.ts"), "export const a = 1;\nexport const b = 3;\n");
      const edited = (await s.next("changeset"))!;
      expect(edited.files.map((f) => f.ops.path)).toEqual(["a.ts"]);
      expect(edited.files[0]!.after).toContain("b = 3");

      mkdirSync(join(repo, "src", "deep"), { recursive: true });
      writeFileSync(join(repo, "src", "deep", "new.ts"), "export const fresh = true;\n");
      const added = (await s.next("changeset"))!;
      expect(added.files.map((f) => [f.ops.path, f.ops.status])).toEqual([
        ["a.ts", "modified"],
        ["src/deep/new.ts", "added"],
      ]);

      // Ignored output does not produce an update.
      mkdirSync(join(repo, "build"), { recursive: true });
      writeFileSync(join(repo, "build", "out.js"), "1");
      expect(await s.next("changeset", 1000)).toBeNull();

      // Committing moves HEAD: the changeset becomes empty again.
      sh(repo, "git", "add", "-A");
      sh(repo, "git", "commit", "-qm", "second");
      const committed = (await s.next("changeset"))!;
      expect(committed.files).toEqual([]);
      expect(await s.stop()).toBe(ExitCode.Ok);
    } finally {
      await s.stop();
    }
  }, 20000);

  test("--staged follows the index, not the working tree; notes follow their lines", async () => {
    const notesFile = join(state, "notes.json");
    writeFileSync(join(repo, "a.ts"), "export const a = 1;\nexport const b = 4;\n");
    sh(repo, "git", "add", "a.ts");
    writeFileSync(notesFile, JSON.stringify({ version: 1, notes: [{ id: "b", file: "a.ts", lines: { start: 2, end: 2 }, body: "b changed" }] }));
    const s = await watchSession("--staged", "--notes", notesFile);
    try {
      expect((await s.next("changeset"))!.files[0]!.after).toContain("b = 4");
      expect((await s.next("notes"))!.notes[0]!.lines).toEqual({ start: 2, end: 2 });

      writeFileSync(join(repo, "a.ts"), "// top\nexport const a = 1;\nexport const b = 4;\n");
      expect(await s.next("changeset", 1000)).toBeNull();

      sh(repo, "git", "add", "a.ts");
      const staged = (await s.next("changeset")) as ChangesetMessage;
      expect(staged.files[0]!.after.startsWith("// top\n")).toBe(true);
      const notes = (await s.next("notes")) as NotesMessage;
      expect(notes.notes[0]).toMatchObject({ id: "b", lines: { start: 3, end: 3 } });
    } finally {
      await s.stop();
      sh(repo, "git", "reset", "-q", "--hard");
    }
  }, 20000);

  test("a range of two revisions cannot be watched (exit 2)", async () => {
    const p = Bun.spawn(["bun", "run", MAIN, "--no-open", "--watch", "HEAD~1..HEAD"], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
    expect(await p.exited).toBe(ExitCode.Usage);
    expect(JSON.parse(await new Response(p.stdout).text()).error.code).toBe("usage");
  });
});
