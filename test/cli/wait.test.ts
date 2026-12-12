import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../../src/cli/exit-codes.ts";
import type { ReviewDocument, ReviewDraft } from "../../src/types/comments.ts";
import type { LaunchResult, ServerMessage, SessionRecord } from "../../src/types/session.ts";

const MAIN = join(import.meta.dir, "..", "..", "src", "cli", "main.ts");
const fixture = (name: string, side: "before" | "after") => readFileSync(join(import.meta.dir, "..", "fixtures", name, `${side}.ts`), "utf8");

let repo: string;
let other: string;
let state: string;
let env: Record<string, string | undefined>;

function sh(cwd: string, ...cmd: string[]): void {
  const p = Bun.spawnSync(cmd, { cwd, env });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "diffeon-wait-"));
  other = mkdtempSync(join(tmpdir(), "diffeon-wait-other-"));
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
  for (const r of [repo, other]) {
    sh(r, "git", "init", "-q", "-b", "main");
    writeFileSync(join(r, "move.ts"), fixture("pure-move", "before"));
    sh(r, "git", "add", "-A");
    sh(r, "git", "commit", "-qm", "first");
    writeFileSync(join(r, "move.ts"), fixture("pure-move", "after"));
  }
});

afterAll(() => {
  for (const d of [repo, other, state]) rmSync(d, { recursive: true, force: true });
});

/** Starts the review UI and resolves with its launch JSON. */
async function launch(cwd: string) {
  const p = Bun.spawn(["bun", "run", MAIN, "--no-open"], { cwd, env, stdout: "pipe", stderr: "ignore" });
  const reader = p.stdout.getReader();
  let out = "";
  while (!out.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return { p, out: JSON.parse(out.split("\n")[0]!) as LaunchResult };
}

/** Runs `diffeon wait`; resolves with its exit code and parsed stdout. */
function wait(cwd: string, ...args: string[]) {
  const p = Bun.spawn(["bun", "run", MAIN, "wait", "--json", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  const done = (async () => {
    const code = await p.exited;
    const stdout = await new Response(p.stdout).text();
    return { code, json: stdout.trim() ? (JSON.parse(stdout.trim().split("\n").at(-1)!) as Record<string, unknown>) : null, lines: stdout.trim().split("\n").length };
  })();
  return { p, done };
}

/** Acts as the browser: waits until an agent is blocked on the session, then sends a review. */
function sendReview(launchUrl: string, review: ReviewDraft): Promise<void> {
  const url = new URL(launchUrl);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${url.host}/ws${url.search}`);
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as ServerMessage;
      if (m.type === "waiting" && m.agents > 0) ws.send(JSON.stringify({ version: 1, type: "review", review }));
      if (m.type === "sent") {
        ws.close();
        resolve();
      }
      if (m.type === "rejected") reject(new Error(m.reason));
    };
    ws.onerror = () => reject(new Error("socket refused"));
  });
}

const review: ReviewDraft = {
  verdict: "changes_requested",
  summary: "Move it back.",
  comments: [{ file: "move.ts", side: "after", lines: { start: 1, end: 2 }, body: "Why here?" }],
};

describe("diffeon wait", () => {
  test("--session blocks until Send to agent, prints the review, exits 0", async () => {
    const ui = await launch(repo);
    try {
      const w = wait(repo, "--session", ui.out.session);
      await sendReview(ui.out.url, review);
      const { code, json, lines } = await w.done;
      expect(code).toBe(ExitCode.Ok);
      expect(lines).toBe(1);
      const doc = json as unknown as ReviewDocument;
      expect(Object.keys(doc).sort()).toEqual(["comments", "sentAt", "session", "source", "summary", "verdict", "version"]);
      expect(doc).toMatchObject({ version: 1, session: ui.out.session, source: { before: "HEAD", after: "worktree" }, ...review });
      expect(Number.isNaN(Date.parse(doc.sentAt))).toBe(false);
    } finally {
      ui.p.kill("SIGINT");
      await ui.p.exited;
    }
  });

  test("without --session, waits on the newest session of the current repository", async () => {
    const mine = await launch(repo);
    const theirs = await launch(other);
    try {
      mkdirSync(join(repo, "sub"), { recursive: true });
      const w = wait(join(repo, "sub"));
      await sendReview(mine.out.url, { verdict: "approve", summary: "", comments: [] });
      const { code, json } = await w.done;
      expect(code).toBe(ExitCode.Ok);
      expect(json).toMatchObject({ session: mine.out.session, verdict: "approve" });
    } finally {
      for (const ui of [mine, theirs]) {
        ui.p.kill("SIGINT");
        await ui.p.exited;
      }
    }
  });

  test("exit 4 when the session closes before a review is sent", async () => {
    const ui = await launch(repo);
    const w = wait(repo, "--session", ui.out.session);
    // Make sure wait is blocked on the server before closing.
    await new Promise<void>((resolve) => {
      const url = new URL(ui.out.url);
      const ws = new WebSocket(`ws://${url.host}/ws${url.search}`);
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as ServerMessage;
        if (m.type === "waiting" && m.agents > 0) {
          ws.close();
          resolve();
        }
      };
    });
    ui.p.kill("SIGINT");
    await ui.p.exited;
    const { code, json } = await w.done;
    expect(code).toBe(ExitCode.SessionClosedUnsent);
    expect(json).toEqual({ version: 1, error: { code: "session_closed", message: expect.any(String) } });
  });

  test("exit 4 for a registered session whose process is gone", async () => {
    const id = "00000000000000ab";
    const dead = Bun.spawnSync(["true"]).pid;
    const record: SessionRecord = {
      version: 1,
      session: id,
      url: `http://127.0.0.1:9/?session=${id}`,
      port: 9,
      pid: dead,
      root: repo,
      source: { before: "HEAD", after: "worktree" },
      startedAt: new Date().toISOString(),
    };
    mkdirSync(join(state, "sessions"), { recursive: true });
    writeFileSync(join(state, "sessions", `${id}.json`), JSON.stringify(record));
    const { code } = await wait(repo, "--session", id).done;
    expect(code).toBe(ExitCode.SessionClosedUnsent);
    // The stale record is cleaned up: asking again finds nothing.
    expect((await wait(repo, "--session", id).done).code).toBe(ExitCode.SessionNotFound);
  });

  test("exit 5 for an unknown session, or none running for this repository", async () => {
    const unknown = await wait(repo, "--session", "0123456789abcdef").done;
    expect(unknown.code).toBe(ExitCode.SessionNotFound);
    expect((unknown.json as { error: { code: string } }).error.code).toBe("session_not_found");
    const none = await wait(repo).done;
    expect(none.code).toBe(ExitCode.SessionNotFound);
  });

  test("exit 2 for bad arguments", async () => {
    expect((await wait(repo, "--session", "nope").done).code).toBe(ExitCode.Usage);
    expect((await wait(repo, "extra").done).code).toBe(ExitCode.Usage);
    expect((await wait(repo, "--bogus").done).code).toBe(ExitCode.Usage);
  });
});
