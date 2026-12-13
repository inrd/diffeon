import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "../../src/cli/exit-codes.ts";
import { SESSION_ID, type ChangesetMessage, type LaunchResult, type SessionRecord } from "../../src/types/session.ts";

const MAIN = join(import.meta.dir, "..", "..", "src", "cli", "main.ts");
const fixture = (name: string, side: "before" | "after") => readFileSync(join(import.meta.dir, "..", "fixtures", name, `${side}.ts`), "utf8");

let repo: string;
let plain: string;
let state: string;
let env: Record<string, string | undefined>;

function sh(cwd: string, ...cmd: string[]): void {
  const p = Bun.spawnSync(cmd, { cwd, env });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "diffeon-launch-"));
  plain = mkdtempSync(join(tmpdir(), "diffeon-plain-"));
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
  writeFileSync(join(repo, "move.ts"), fixture("pure-move", "before"));
  sh(repo, "git", "add", "-A");
  sh(repo, "git", "commit", "-qm", "first");
  writeFileSync(join(repo, "move.ts"), fixture("pure-move", "after"));
});

afterAll(() => {
  for (const d of [repo, plain, state]) rmSync(d, { recursive: true, force: true });
});

/** Starts `diffeon` and resolves once it printed its first stdout line. */
async function launch(cwd: string, ...args: string[]) {
  const p = Bun.spawn(["bun", "run", MAIN, ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  const reader = p.stdout.getReader();
  let out = "";
  while (!out.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  const rest = async () => {
    let tail = out.slice(out.indexOf("\n") + 1);
    for (let r = await reader.read(); !r.done; r = await reader.read()) tail += new TextDecoder().decode(r.value);
    return tail;
  };
  return { p, line: out.split("\n")[0]!.trim(), rest };
}

function receive(url: string): Promise<ChangesetMessage> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onmessage = (e) => {
      resolve(JSON.parse(String(e.data)) as ChangesetMessage);
      ws.close();
    };
    ws.onerror = () => reject(new Error("socket refused"));
  });
}

describe("diffeon (launch the review UI)", () => {
  test("--no-open prints {version, url, session}, serves the changeset, exits 0 on SIGINT", async () => {
    const { p, line, rest } = await launch(repo, "--no-open");
    try {
      const out = JSON.parse(line) as LaunchResult;
      expect(Object.keys(out).sort()).toEqual(["session", "url", "version"]);
      expect(out.version).toBe(1);
      expect(out.session).toMatch(SESSION_ID);
      const url = new URL(out.url);
      expect(url.hostname).toBe("127.0.0.1");
      expect(url.searchParams.get("session")).toBe(out.session);

      expect((await fetch(out.url)).status).toBe(200);
      const msg = await receive(`ws://${url.host}/ws?session=${out.session}`);
      expect(msg.type).toBe("changeset");
      expect(msg.session).toBe(out.session);
      expect(msg.source).toEqual({ before: "HEAD", after: "worktree" });
      expect(msg.files.map((f) => f.ops.path)).toEqual(["move.ts"]);
      expect(msg.files[0]!.before).toBe(fixture("pure-move", "before"));
      expect(msg.files[0]!.after).toBe(fixture("pure-move", "after"));
      expect(msg.files[0]!.ops.ops.some((o) => o.kind === "move")).toBe(true);
      // The browser gets the syntax tokens the engine compared.
      expect(msg.files[0]!.ops.syntax).toBe("typescript");
      const lines = fixture("pure-move", "after").split("\n").length - 1;
      expect(msg.files[0]!.tokens?.after.length).toBe(lines);

      const record = join(state, "sessions", `${out.session}.json`);
      const r = JSON.parse(readFileSync(record, "utf8")) as SessionRecord;
      expect(r).toMatchObject({ version: 1, session: out.session, url: out.url, port: Number(url.port) });
      expect(r.root).toEndWith(repo.split("/").at(-1)!);

      p.kill("SIGINT");
      expect(await p.exited).toBe(ExitCode.Ok);
      expect(existsSync(record)).toBe(false);
      expect(await rest()).toBe(""); // nothing after the JSON line
    } finally {
      p.kill();
    }
  });

  test("--port picks the port; a busy port is exit 6", async () => {
    const first = await launch(repo, "--no-open", "--staged", "--port", "0");
    try {
      const port = Number(new URL((JSON.parse(first.line) as LaunchResult).url).port);
      const second = await launch(repo, "--no-open", "--port", String(port));
      expect(await second.p.exited).toBe(ExitCode.Server);
      expect(JSON.parse(second.line).error.code).toBe("server");
    } finally {
      first.p.kill();
      await first.p.exited;
    }
  });

  test("bad --port is exit 2; outside a repository is exit 3", async () => {
    const bad = await launch(repo, "--no-open", "--port", "http");
    expect(await bad.p.exited).toBe(ExitCode.Usage);
    expect(JSON.parse(bad.line).error.code).toBe("usage");
    const outside = await launch(plain, "--no-open");
    expect(await outside.p.exited).toBe(ExitCode.Git);
    expect(JSON.parse(outside.line).error.code).toBe("git");
  });
});
