#!/usr/bin/env bun
/**
 * Release smoke test: builds the single binary (`bun run build` → dist/diffeon) and runs the
 * compiled binary, not `bun run`, against a temporary git repository:
 *
 *   ops --json (with the embedded tree-sitter grammars), the review UI (HTML-import bundle: page, JS and CSS chunks), the WebSocket
 *   changeset, --watch picking up an edit, note, focus, a review sent over the socket and received
 *   by wait, and a clean exit on SIGINT.
 *
 * Kept out of `bun test` because it builds an ~90 MB binary. Run: `bun run smoke`.
 * Pass `--no-build` to test an existing dist/diffeon (or DIFFEON_BIN=<path> for another binary).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };
import type { ReviewDocument } from "../src/types/comments.ts";
import type { FocusResult, NoteResult } from "../src/types/notes.ts";
import type { OpsDocument } from "../src/types/ops.ts";
import type { ChangesetMessage, LaunchResult, ServerMessage } from "../src/types/session.ts";

const ROOT = resolve(import.meta.dir, "..");
const BIN = process.env.DIFFEON_BIN ? resolve(process.env.DIFFEON_BIN) : join(ROOT, "dist", process.platform === "win32" ? "diffeon.exe" : "diffeon");

let failures = 0;
function check(what: string, ok: boolean, detail?: unknown): void {
  if (ok) console.error(`ok    ${what}`);
  else {
    failures++;
    console.error(`FAIL  ${what}${detail === undefined ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  }
}

if (!process.argv.includes("--no-build") && !process.env.DIFFEON_BIN) {
  const b = Bun.spawnSync(["bun", "run", "build"], { cwd: ROOT, stdout: "inherit", stderr: "inherit" });
  if (b.exitCode !== 0) {
    console.error("build failed");
    process.exit(1);
  }
}

const repo = mkdtempSync(join(tmpdir(), "diffeon-smoke-"));
const state = mkdtempSync(join(tmpdir(), "diffeon-smoke-state-"));
const env = {
  ...process.env,
  DIFFEON_STATE_DIR: state,
  GIT_AUTHOR_NAME: "smoke",
  GIT_AUTHOR_EMAIL: "smoke@example.com",
  GIT_COMMITTER_NAME: "smoke",
  GIT_COMMITTER_EMAIL: "smoke@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
};
const git = (...args: string[]) => {
  const p = Bun.spawnSync(["git", ...args], { cwd: repo, env });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
};
/** Runs the binary to completion; JSON stdout parsed. */
async function run<T>(...args: string[]): Promise<{ code: number; out: T }> {
  const p = Bun.spawn([BIN, ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
  const [code, text] = await Promise.all([p.exited, new Response(p.stdout).text()]);
  let out: unknown = null;
  try {
    out = JSON.parse(text);
  } catch {
    out = text;
  }
  return { code, out: out as T };
}

let server: ReturnType<typeof Bun.spawn> | null = null;
try {
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.ts"), "export function a() {\n  return 1;\n}\n\nexport function b() {\n  return 2;\n}\n");
  git("add", "-A");
  git("commit", "-qm", "first");
  writeFileSync(join(repo, "a.ts"), "export function b() {\n  return 2;\n}\n\nexport function a() {\n  return 1;\n}\n");

  const version = await run<{ diffeon: string }>("--version");
  check("--version is the package.json version", version.code === 0 && version.out.diffeon === pkg.version, version.out);

  const ops = await run<OpsDocument>("ops", "--json");
  check("ops --json", ops.code === 0 && ops.out.files?.[0]?.ops.some((o) => o.kind === "move") === true, ops.out);
  check("ops parsed with the embedded tree-sitter grammar", ops.out.files?.[0]?.syntax === "typescript", ops.out.files?.[0]?.syntax ?? "no syntax");

  // The review UI, watching.
  const p = Bun.spawn([BIN, "--no-open", "--watch"], { cwd: repo, env, stdout: "pipe", stderr: "inherit" });
  server = p;
  const reader = p.stdout.getReader();
  let line = "";
  while (!line.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("diffeon exited before printing its URL");
    line += new TextDecoder().decode(value);
  }
  const launch = JSON.parse(line.split("\n")[0]!) as LaunchResult;
  check("launch prints {url, session}", typeof launch.url === "string" && typeof launch.session === "string", launch);
  const base = new URL(launch.url);

  const page = await fetch(launch.url);
  const html = await page.text();
  check("serves the UI page", page.status === 200 && html.includes("<title>diffeon</title>"), page.status);
  const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]!);
  check("page links its bundled JS and CSS", assets.some((a) => a.endsWith(".js")) && assets.some((a) => a.endsWith(".css")), assets);
  for (const a of assets) {
    const r = await fetch(new URL(a, base));
    const body = await r.text();
    check(`serves ${a}`, r.status === 200 && body.length > 100, r.status);
    if (a.endsWith(".js")) check("JS bundle is the diffeon UI", body.includes("/ws?session="));
  }

  const queue: ServerMessage[] = [];
  let wake: (() => void) | null = null;
  const ws = new WebSocket(`ws://${base.host}/ws?session=${launch.session}`);
  ws.onmessage = (e) => {
    queue.push(JSON.parse(String(e.data)) as ServerMessage);
    wake?.();
  };
  async function next<T extends ServerMessage["type"]>(type: T, ms = 5000): Promise<Extract<ServerMessage, { type: T }> | null> {
    const end = Date.now() + ms;
    for (;;) {
      const i = queue.findIndex((m) => m.type === type);
      if (i >= 0) return queue.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
      if (Date.now() >= end) return null;
      await Promise.race([new Promise<void>((r) => (wake = r)), Bun.sleep(end - Date.now())]);
    }
  }
  const first = (await next("changeset")) as ChangesetMessage | null;
  check("WebSocket sends the changeset", first?.files[0]?.ops.path === "a.ts" && first.watching === true);
  check("changeset carries the syntax tokens", first?.files[0]?.tokens?.after.length === 7);

  writeFileSync(join(repo, "a.ts"), "export function b() {\n  return 2;\n}\n\nexport function a() {\n  return 10;\n}\n");
  const updated = await next("changeset");
  check("--watch pushes an edit", updated?.files[0]?.after.includes("return 10") === true);

  const note = await run<NoteResult>("note", "--session", launch.session, "--file", "a.ts", "--line", "6", "--text", "now 10");
  check("note", note.code === 0 && note.out.note?.lines.start === 6, note.out);
  let notes = await next("notes");
  while (notes && notes.notes.length === 0) notes = await next("notes"); // skip the ones sent before the note
  check("note reaches the UI", notes?.added === note.out.note?.id);

  const focus = await run<FocusResult>("focus", "--session", launch.session, "a.ts:6");
  check("focus", focus.code === 0 && focus.out.browsers === 1, focus.out);
  check("focus reaches the UI", (await next("focus"))?.line === 6);

  const waiting = run<ReviewDocument>("wait", "--session", launch.session, "--json");
  // Send once the server says an agent is blocked in wait.
  for (let m = await next("waiting"); m && m.agents === 0; m = await next("waiting"));
  ws.send(JSON.stringify({ version: 1, type: "review", review: { verdict: "approve", summary: "ship it", comments: [{ file: "a.ts", side: "after", lines: { start: 6, end: 6 }, body: "ok" }] } }));
  const review = await waiting;
  check("wait gets the review", review.code === 0 && review.out.verdict === "approve" && review.out.comments?.length === 1, review.out);

  ws.close();
  p.kill("SIGINT");
  check("exits 0 on SIGINT", (await p.exited) === 0);
  server = null;
} catch (e) {
  failures++;
  console.error(`FAIL  ${e instanceof Error ? e.message : String(e)}`);
} finally {
  server?.kill();
  rmSync(repo, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
}

console.error(failures ? `${failures} check(s) failed` : "smoke test passed");
process.exit(failures ? 1 : 0);
