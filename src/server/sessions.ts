import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SESSION_ID, type SessionRecord } from "../types/session.ts";

/** Where running sessions are registered. `DIFFEON_STATE_DIR` overrides it (tests use that). */
export function stateDir(env: Record<string, string | undefined> = process.env): string {
  if (env.DIFFEON_STATE_DIR) return env.DIFFEON_STATE_DIR;
  if (process.platform === "win32" && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, "diffeon");
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "diffeon");
}

const sessionsDir = () => join(stateDir(), "sessions");

export function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function writeSession(r: SessionRecord): string {
  const dir = sessionsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${r.session}.json`);
  writeFileSync(file, JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
  return file;
}

export function readSession(id: string): SessionRecord | null {
  if (!SESSION_ID.test(id)) return null;
  try {
    return JSON.parse(readFileSync(join(sessionsDir(), `${id}.json`), "utf8")) as SessionRecord;
  } catch {
    return null;
  }
}

export function removeSession(id: string): void {
  if (SESSION_ID.test(id)) rmSync(join(sessionsDir(), `${id}.json`), { force: true });
}

/** Every registered session, newest first. Unreadable records are skipped. */
export function listSessions(): SessionRecord[] {
  let names: string[];
  try {
    names = readdirSync(sessionsDir());
  } catch {
    return [];
  }
  const out: SessionRecord[] = [];
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const r = readSession(n.slice(0, -".json".length));
    if (r) out.push(r);
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** Whether the process that registered a session still runs. */
export function isAlive(r: SessionRecord): boolean {
  try {
    process.kill(r.pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists but belongs to someone else.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
