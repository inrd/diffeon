import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../../src/cli/exit-codes.ts";
import type { FocusResult, NoteResult } from "../../src/types/notes.ts";
import type { LaunchResult, ServerMessage, SessionRecord } from "../../src/types/session.ts";

const MAIN = join(import.meta.dir, "..", "..", "src", "cli", "main.ts");
const fixture = (side: "before" | "after") => readFileSync(join(import.meta.dir, "..", "fixtures", "pure-move", `${side}.ts`), "utf8");

let repo: string;
let state: string;
let env: Record<string, string | undefined>;

function sh(cwd: string, ...cmd: string[]): void {
  const p = Bun.spawnSync(cmd, { cwd, env });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "diffeon-notes-"));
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
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "move.ts"), fixture("before"));
  sh(repo, "git", "add", "-A");
  sh(repo, "git", "commit", "-qm", "first");
  writeFileSync(join(repo, "src", "move.ts"), fixture("after"));
});

afterAll(() => {
  for (const d of [repo, state]) rmSync(d, { recursive: true, force: true });
});

/** Runs a diffeon command to completion. */
async function run(cwd: string, args: string[], stdin?: string) {
  const p = Bun.spawn(["bun", "run", MAIN, ...args], { cwd, env, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const code = await p.exited;
  const out = (await new Response(p.stdout).text()).trim();
  const err = await new Response(p.stderr).text();
  return { code, err, lines: out ? out.split("\n").length : 0, json: out ? (JSON.parse(out.split("\n").at(-1)!) as Record<string, unknown>) : null };
}

/** Starts the review UI; resolves with its launch JSON, or with its exit code if it refused to start. */
async function launch(cwd: string, ...args: string[]) {
  const p = Bun.spawn(["bun", "run", MAIN, "--no-open", ...args], { cwd, env, stdout: "pipe", stderr: "ignore" });
  const reader = p.stdout.getReader();
  let out = "";
  while (!out.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const json = JSON.parse(out.split("\n")[0]!) as LaunchResult & { error?: { code: string; message: string } };
  const stop = async () => {
    p.kill("SIGINT");
    await p.exited;
  };
  return { p, out: json, stop };
}

/** Acts as a browser tab: resolves with the first message matching `pred`. */
function tabMessage(url: string, pred: (m: ServerMessage) => boolean): Promise<ServerMessage> {
  const u = new URL(url);
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${u.host}/ws${u.search}`);
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as ServerMessage;
      if (pred(m)) {
        ws.close();
        resolve(m);
      }
    };
  });
}

describe("diffeon --notes", () => {
  test("loads a sidecar and sends its notes and tour to the UI", async () => {
    writeFileSync(
      join(repo, "notes.json"),
      JSON.stringify({ version: 1, notes: [{ id: "move", file: "src/move.ts", op: "op-5", title: "Moved down", body: "No edits." }], tour: ["move"] }),
    );
    const ui = await launch(repo, "--notes", "notes.json");
    try {
      const m = await tabMessage(ui.out.url, (m) => m.type === "notes");
      expect(m).toMatchObject({ notes: [{ id: "move", side: "after", lines: { start: 14, end: 17 }, origin: "sidecar" }], tour: [{ kind: "note", note: "move" }] });
    } finally {
      await ui.stop();
    }
  });

  test("an invalid sidecar is refused before the server starts: exit 2, invalid_notes", async () => {
    writeFileSync(join(repo, "bad.json"), JSON.stringify({ version: 1, notes: [{ file: "src/nope.ts", lines: { start: 1, end: 1 }, body: "x" }] }));
    writeFileSync(join(repo, "broken.json"), "{");
    for (const [file, reason] of [
      ["bad.json", "not a file of this changeset"],
      ["broken.json", "not valid JSON"],
      ["missing.json", "cannot be read"],
    ]) {
      const r = await run(repo, ["--no-open", "--notes", file!]);
      expect(r.code).toBe(ExitCode.Usage);
      expect(r.json).toEqual({ version: 1, error: { code: "invalid_notes", message: expect.stringContaining(reason!) } });
    }
  });
});

describe("diffeon note / focus", () => {
  test("note adds a note live; focus jumps open tabs; both print stable JSON", async () => {
    const ui = await launch(repo);
    try {
      const session = ui.out.session;
      const pushed = tabMessage(ui.out.url, (m) => m.type === "notes" && m.added !== undefined);
      // From a subdirectory: `./move.ts` is resolved from the cwd.
      const n = await run(join(repo, "src"), ["note", "--session", session, "--file", "./move.ts", "--line", "14-15", "--text", "Moved **unchanged**", "--author", "agent", "--json"]);
      expect(n.code).toBe(ExitCode.Ok);
      expect(n.lines).toBe(1);
      expect(n.json as unknown as NoteResult).toEqual({
        version: 1,
        session,
        note: { id: "note-1", file: "src/move.ts", side: "after", lines: { start: 14, end: 15 }, body: "Moved **unchanged**", author: "agent", origin: "live" },
      });
      expect(await pushed).toMatchObject({ type: "notes", added: "note-1" });

      // --op without --line, body from stdin, session found from the repository.
      const s = await run(repo, ["note", "--file", "src/move.ts", "--op", "op-2", "--title", "Gone", "--text", "-"], "multi\nline");
      expect(s.code).toBe(ExitCode.Ok);
      expect((s.json as unknown as NoteResult).note).toMatchObject({ id: "note-2", side: "before", lines: { start: 7, end: 7 }, op: "op-2", title: "Gone", body: "multi\nline" });

      const jumped = tabMessage(ui.out.url, (m) => m.type === "focus");
      const f = await run(repo, ["focus", "--session", session, "src/move.ts:16"]);
      expect(f.code).toBe(ExitCode.Ok);
      expect(f.json as unknown as FocusResult).toEqual({ version: 1, session, file: "src/move.ts", side: "after", line: 16, browsers: expect.any(Number) });
      expect(await jumped).toEqual({ version: 1, type: "focus", file: "src/move.ts", side: "after", line: 16 });

      const whole = await run(repo, ["focus", "src/move.ts", "--side", "before"]);
      expect(whole.json).toEqual({ version: 1, session, file: "src/move.ts", side: "before", browsers: expect.any(Number) });
    } finally {
      await ui.stop();
    }
  });

  test("--claim is checked against the ops: the note carries the check, stderr warns when it fails", async () => {
    const ui = await launch(repo);
    try {
      const s = ui.out.session;
      const ok = await run(repo, ["note", "--session", s, "--file", "src/move.ts", "--op", "op-5", "--text", "x", "--claim", "pure-move"]);
      expect(ok.code).toBe(ExitCode.Ok);
      expect((ok.json as unknown as NoteResult).note).toMatchObject({ claim: { kind: "pure-move" }, check: { holds: true, ops: ["op-5"] } });
      expect(ok.err).not.toContain("warning");
      const bad = await run(repo, ["note", "--session", s, "--file", "src/move.ts", "--line", "13-17", "--text", "x", "--claim", "rename:a:b"]);
      // A claim that doesn't hold is still a note: the human sees the mismatch.
      expect(bad.code).toBe(ExitCode.Ok);
      expect((bad.json as unknown as NoteResult).note).toMatchObject({ claim: { kind: "rename", from: "a", to: "b" }, check: { holds: false } });
      expect(bad.err).toContain(`warning: note ${(bad.json as unknown as NoteResult).note.id} claims rename a → b, but op-4 is an insertion (L13)`);
    } finally {
      await ui.stop();
    }
  });

  test("exit 2 when the session refuses the note or focus (anchor outside the changeset)", async () => {
    const ui = await launch(repo);
    try {
      const s = ui.out.session;
      const bad = await run(repo, ["note", "--session", s, "--file", "src/move.ts", "--line", "99", "--text", "x"]);
      expect(bad.code).toBe(ExitCode.Usage);
      expect(bad.json).toEqual({ version: 1, error: { code: "invalid_note", message: expect.stringContaining("1..17") } });
      const f = await run(repo, ["focus", "--session", s, "other.ts:1"]);
      expect(f.code).toBe(ExitCode.Usage);
      expect((f.json as { error: { code: string } }).error.code).toBe("invalid_focus");
    } finally {
      await ui.stop();
    }
  });

  test("exit 5 for an unknown session, a dead one, or none for this repository", async () => {
    for (const cmd of [
      ["note", "--file", "src/move.ts", "--line", "1", "--text", "x"],
      ["focus", "src/move.ts:1"],
    ]) {
      const unknown = await run(repo, [...cmd, "--session", "0123456789abcdef"]);
      expect(unknown.code).toBe(ExitCode.SessionNotFound);
      expect((unknown.json as { error: { code: string } }).error.code).toBe("session_not_found");
      expect((await run(repo, cmd)).code).toBe(ExitCode.SessionNotFound);
    }
    const id = "00000000000000cd";
    const record: SessionRecord = {
      version: 1,
      session: id,
      url: `http://127.0.0.1:9/?session=${id}`,
      port: 9,
      pid: Bun.spawnSync(["true"]).pid,
      root: repo,
      source: { before: "HEAD", after: "worktree" },
      startedAt: new Date().toISOString(),
    };
    mkdirSync(join(state, "sessions"), { recursive: true });
    writeFileSync(join(state, "sessions", `${id}.json`), JSON.stringify(record));
    expect((await run(repo, ["focus", "--session", id, "src/move.ts"])).code).toBe(ExitCode.SessionNotFound);
  });

  test("exit 2 for bad arguments", async () => {
    const s = "0123456789abcdef";
    for (const args of [
      ["note", "--session", s, "--line", "1", "--text", "x"],
      ["note", "--session", s, "--file", "a.ts", "--text", "x"],
      ["note", "--session", s, "--file", "a.ts", "--line", "1"],
      ["note", "--session", s, "--file", "a.ts", "--line", "3-2", "--text", "x"],
      ["note", "--session", s, "--file", "a.ts", "--line", "1", "--text", "x", "--side", "left"],
      ["note", "--session", s, "--file", "a.ts", "--line", "1", "--text", "x", "--claim", "moved"],
      ["note", "--session", "nope", "--file", "a.ts", "--line", "1", "--text", "x"],
      ["focus", "--session", s],
      ["focus", "--session", s, "a.ts", "b.ts"],
      ["focus", "--session", s, "a.ts:0"],
      ["focus", "--bogus", "a.ts"],
    ]) {
      const r = await run(repo, args);
      expect({ args, code: r.code }).toEqual({ args, code: ExitCode.Usage });
      expect((r.json as { error: { code: string } }).error.code).toBe("usage");
    }
  });
});
