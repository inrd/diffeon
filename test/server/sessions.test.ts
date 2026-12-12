import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimPendingReview,
  listPendingReviews,
  listSessions,
  newSessionId,
  pruneStaleReviews,
  REVIEW_RETENTION_MS,
  savePendingReview,
} from "../../src/server/sessions.ts";
import type { ReviewDocument } from "../../src/types/comments.ts";

let state: string;
const saved = process.env.DIFFEON_STATE_DIR;

beforeAll(() => {
  state = mkdtempSync(join(tmpdir(), "diffeon-sessions-"));
  process.env.DIFFEON_STATE_DIR = state;
});

afterAll(() => {
  if (saved === undefined) delete process.env.DIFFEON_STATE_DIR;
  else process.env.DIFFEON_STATE_DIR = saved;
  rmSync(state, { recursive: true, force: true });
});

const dir = () => join(state, "sessions");
const doc = (session: string, summary = "s", sentAt = new Date().toISOString()): ReviewDocument => ({
  version: 1,
  session,
  source: { before: "HEAD", after: "worktree" },
  sentAt,
  verdict: "approve",
  summary,
  comments: [],
});

describe("pending reviews on disk", () => {
  test("saved atomically and owner-only; a newer send replaces it; claimed once", () => {
    const id = newSessionId();
    savePendingReview("/repo", doc(id, "first"));
    savePendingReview("/repo", doc(id, "second"));
    const file = join(dir(), `${id}.review.json`);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    // No temporary files are left behind, and session listing ignores review files.
    expect(readdirSync(dir()).filter((n) => n.startsWith(id))).toEqual([`${id}.review.json`]);
    expect(listSessions()).toEqual([]);
    const got = claimPendingReview(id);
    expect(got).toMatchObject({ version: 1, root: "/repo", review: { session: id, summary: "second" } });
    expect(claimPendingReview(id)).toBeNull();
    expect(readdirSync(dir()).filter((n) => n.startsWith(id))).toEqual([]);
  });

  test("an unreadable file is dropped, not delivered", () => {
    const id = newSessionId();
    writeFileSync(join(dir(), `${id}.review.json`), "{not json");
    expect(claimPendingReview(id)).toBeNull();
    expect(existsSync(join(dir(), `${id}.review.json`))).toBe(false);
  });

  test("listed newest first with their roots", () => {
    const a = newSessionId();
    const b = newSessionId();
    savePendingReview("/a", doc(a, "a", "2026-01-01T00:00:00.000Z"));
    savePendingReview("/b", doc(b, "b", "2026-02-01T00:00:00.000Z"));
    const listed = listPendingReviews().filter((p) => p.session === a || p.session === b);
    expect(listed.map((p) => [p.session, p.root])).toEqual([
      [b, "/b"],
      [a, "/a"],
    ]);
    claimPendingReview(a);
    claimPendingReview(b);
  });

  test("pruning removes reviews past retention and old leftovers, keeps the rest", () => {
    const fresh = newSessionId();
    const old = newSessionId();
    savePendingReview("/repo", doc(fresh));
    savePendingReview("/repo", doc(old));
    const oldTmp = join(dir(), `${old}.review.${newSessionId()}.tmp`);
    const newTmp = join(dir(), `${fresh}.review.${newSessionId()}.claim`);
    const record = join(dir(), `${old}.json`);
    for (const f of [oldTmp, newTmp, record]) writeFileSync(f, "{}");
    const now = Date.now();
    const ago = (ms: number) => new Date(now - ms);
    utimesSync(join(dir(), `${old}.review.json`), ago(REVIEW_RETENTION_MS + 1000), ago(REVIEW_RETENTION_MS + 1000));
    utimesSync(join(dir(), `${fresh}.review.json`), ago(REVIEW_RETENTION_MS - 60_000), ago(REVIEW_RETENTION_MS - 60_000));
    utimesSync(oldTmp, ago(2 * 60 * 60 * 1000), ago(2 * 60 * 60 * 1000));
    utimesSync(record, ago(REVIEW_RETENTION_MS * 2), ago(REVIEW_RETENTION_MS * 2));
    pruneStaleReviews(now);
    expect(existsSync(join(dir(), `${old}.review.json`))).toBe(false);
    expect(existsSync(oldTmp)).toBe(false);
    expect(existsSync(join(dir(), `${fresh}.review.json`))).toBe(true);
    expect(existsSync(newTmp)).toBe(true);
    // Session records are not this rule's business.
    expect(existsSync(record)).toBe(true);
    for (const f of [newTmp, record]) rmSync(f);
    claimPendingReview(fresh);
  });

  test("pruning a missing state dir is a no-op", () => {
    const prev = process.env.DIFFEON_STATE_DIR;
    process.env.DIFFEON_STATE_DIR = join(state, "nope");
    expect(() => pruneStaleReviews()).not.toThrow();
    process.env.DIFFEON_STATE_DIR = prev;
  });
});
