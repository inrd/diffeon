import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ReviewDocument } from "../types/comments.ts";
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

function ensureSessionsDir(): string {
  const dir = sessionsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function writeSession(r: SessionRecord): string {
  const file = join(ensureSessionsDir(), `${r.session}.json`);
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
    if (!n.endsWith(".json") || n.endsWith(REVIEW_SUFFIX)) continue;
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

/*
 * Pending reviews (SOL-202). A review the human sends while no `diffeon wait` is blocked is kept
 * in memory by the server and also written to `<state dir>/sessions/<id>.review.json`, so it
 * outlives the `diffeon` process. The file is kept when the session closes.
 *
 * Delivered once: whoever hands the review out removes the file. The live server does it when a
 * `wait` takes the review from memory; `wait` reads the file itself only when the session is no
 * longer running, and claims it first by renaming it to a unique name, so two concurrent `wait`s
 * never both get it.
 *
 * Cleanup: a file is deleted on delivery. Files older than REVIEW_RETENTION_MS (by mtime), and
 * leftovers of an interrupted write or claim older than LEFTOVER_MS, are pruned whenever
 * `diffeon` starts a session or `wait` runs.
 */

const REVIEW_SUFFIX = ".review.json";
/** How long an undelivered review is kept after it was sent. */
export const REVIEW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Temporary files of a write or claim that never finished. */
const LEFTOVER_MS = 60 * 60 * 1000;
const LEFTOVER = /^[0-9a-f]{16}\.review\.[0-9a-f]{16}\.(tmp|claim)$/;

/** On-disk form of a pending review. Internal to diffeon; not part of the agent-facing JSON. */
export interface StoredReview {
  version: 1;
  /** Repository root of the session, so `wait` without `--session` can find it. */
  root: string;
  review: ReviewDocument;
}

const reviewPath = (id: string) => join(sessionsDir(), `${id}${REVIEW_SUFFIX}`);

/** Writes the pending review of a session, replacing an older one. Atomic, owner-only. */
export function savePendingReview(root: string, review: ReviewDocument): void {
  if (!SESSION_ID.test(review.session)) throw new Error(`bad session id ${review.session}`);
  const dir = ensureSessionsDir();
  const tmp = join(dir, `${review.session}.review.${newSessionId()}.tmp`);
  const stored: StoredReview = { version: 1, root, review };
  try {
    writeFileSync(tmp, JSON.stringify(stored) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, reviewPath(review.session));
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Forgets the pending review of a session (it was delivered). */
export function clearPendingReview(id: string): void {
  if (SESSION_ID.test(id)) rmSync(reviewPath(id), { force: true });
}

/**
 * Takes the pending review of a session, if there is one: at most one caller ever gets it. An
 * unreadable file is dropped and reported as none.
 */
export function claimPendingReview(id: string): StoredReview | null {
  if (!SESSION_ID.test(id)) return null;
  const claimed = join(sessionsDir(), `${id}.review.${newSessionId()}.claim`);
  try {
    renameSync(reviewPath(id), claimed);
  } catch {
    return null;
  }
  try {
    const stored = JSON.parse(readFileSync(claimed, "utf8")) as StoredReview;
    return stored.version === 1 && stored.review?.session === id ? stored : null;
  } catch {
    return null;
  } finally {
    rmSync(claimed, { force: true });
  }
}

/** Session ids, roots and send times of every pending review, newest first. Does not claim them. */
export function listPendingReviews(): { session: string; root: string; sentAt: string }[] {
  let names: string[];
  try {
    names = readdirSync(sessionsDir());
  } catch {
    return [];
  }
  const out: { session: string; root: string; sentAt: string }[] = [];
  for (const n of names) {
    if (!n.endsWith(REVIEW_SUFFIX)) continue;
    const session = n.slice(0, -REVIEW_SUFFIX.length);
    if (!SESSION_ID.test(session)) continue;
    try {
      const s = JSON.parse(readFileSync(join(sessionsDir(), n), "utf8")) as StoredReview;
      if (typeof s.root === "string" && typeof s.review?.sentAt === "string") out.push({ session, root: s.root, sentAt: s.review.sentAt });
    } catch {
      // Being written or claimed right now, or broken: pruning deals with it.
    }
  }
  return out.sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

/** Deletes pending reviews past their retention and leftovers of interrupted writes or claims. */
export function pruneStaleReviews(now: number = Date.now()): void {
  let names: string[];
  try {
    names = readdirSync(sessionsDir());
  } catch {
    return;
  }
  for (const n of names) {
    const maxAge = n.endsWith(REVIEW_SUFFIX) ? REVIEW_RETENTION_MS : LEFTOVER.test(n) ? LEFTOVER_MS : null;
    if (maxAge === null) continue;
    const file = join(sessionsDir(), n);
    try {
      if (now - statSync(file).mtimeMs > maxAge) rmSync(file, { force: true });
    } catch {
      // Gone already.
    }
  }
}
