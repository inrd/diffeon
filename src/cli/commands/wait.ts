import { claimPendingReview, isAlive, pruneStaleReviews, readSession, removeSession } from "../../server/sessions.ts";
import type { ReviewDocument } from "../../types/comments.ts";
import { SESSION_ID, type SessionRecord } from "../../types/session.ts";
import { parseArgs, UsageError, type ParsedArgs } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";
import { claimNewestReview, newestSession } from "../session.ts";

export const WAIT_HELP = `usage: diffeon wait [--session <id>] [--timeout <duration>] [--json]`;

/** `--timeout` values: a number of seconds, or a number followed by s, m or h (`90s`, `30m`, `2h`). */
export function parseDuration(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(text.trim());
  if (!m) return null;
  const ms = Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[(m[2] ?? "s") as "s" | "m" | "h"];
  return ms > 0 && Number.isFinite(ms) ? ms : null;
}

/**
 * `diffeon wait`: block until the human presses "Send to agent", print the review document, exit 0.
 * Without `--session`, waits on the newest running session of the repository `cwd` is in (any
 * session, outside a repository). Output is always JSON.
 *
 * A review sent while no `wait` was blocked outlives its session (see sessions.ts). `--session`
 * on a session that is no longer running delivers that review before reporting it closed (4) or
 * unknown (5). Without `--session`, when no session of the repository runs, the newest such
 * review of the repository is delivered. Either way it is delivered once.
 *
 * `--timeout` stops waiting after that long (7) and leaves the session running: a review sent
 * later is kept for the next `wait`. It keeps a forgotten background `wait` from living forever.
 */
export async function waitCommand(argv: string[], cwd: string): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv, { flags: ["json"], options: ["session", "timeout"] });
    if (args.positionals.length || args.rest.length) throw new UsageError(`unexpected argument '${[...args.positionals, ...args.rest][0]}'`);
    const id = args.options.get("session");
    if (id !== undefined && !SESSION_ID.test(id)) throw new UsageError(`--session must be 16 hex characters, got '${id}'`);
    const timeout = args.options.get("timeout");
    if (timeout !== undefined && parseDuration(timeout) === null)
      throw new UsageError(`--timeout must be a positive duration such as 90s, 30m or 2h, got '${timeout}'`);
  } catch (e) {
    if (e instanceof UsageError) {
      fail("usage", `${e.message}\n${WAIT_HELP}`, true);
      return ExitCode.Usage;
    }
    throw e;
  }

  pruneStaleReviews();
  const id = args.options.get("session");
  let record: SessionRecord | null;
  if (id !== undefined) {
    record = readSession(id);
    if (!record) {
      const stored = claimPendingReview(id);
      if (stored) return deliver(stored.review);
      fail("session_not_found", `no session ${id}`, true);
      return ExitCode.SessionNotFound;
    }
    if (!isAlive(record)) {
      removeSession(id);
      return closedUnsent(id);
    }
  } else {
    record = newestSession(cwd);
    if (!record) {
      const stored = claimNewestReview(cwd);
      if (stored) return deliver(stored.review);
      fail("session_not_found", "no running diffeon session for this repository; pass --session <id>", true);
      return ExitCode.SessionNotFound;
    }
  }

  const timeoutText = args.options.get("timeout");
  const timeoutMs = timeoutText === undefined ? null : parseDuration(timeoutText);
  log(`waiting for the review of session ${record.session}${timeoutText ? ` (for up to ${timeoutText})` : ""}`);
  let res: Response;
  try {
    // Bun-specific: no idle timeout of its own, the human takes as long as they take. Only
    // `--timeout` cuts it short; the server then drops this waiter and keeps the next review.
    const init = { method: "POST", timeout: false, ...(timeoutMs !== null ? { signal: AbortSignal.timeout(timeoutMs) } : {}) } as RequestInit;
    res = await fetch(`http://127.0.0.1:${record.port}/api/wait?session=${record.session}`, init);
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError") return timedOut(record);
    return closedUnsent(record.session);
  }
  if (res.status === 200) {
    let doc: ReviewDocument;
    try {
      doc = (await res.json()) as ReviewDocument;
    } catch {
      return closedUnsent(record.session);
    }
    return deliver(doc);
  }
  // 410: the session ended unsent. 404 / 403: whatever holds that port now is not this session.
  return closedUnsent(record.session);
}

function deliver(doc: ReviewDocument): number {
  printJson(doc);
  log(`review received: ${doc.verdict}, ${doc.comments.length} comment(s)${doc.action ? `, action ${doc.action}` : ""}`);
  return ExitCode.Ok;
}

/** `--timeout` ran out. The session is still running: say so, with the URL to point the user at. */
function timedOut(record: SessionRecord): number {
  fail("wait_timeout", `no review was sent before the timeout; session ${record.session} is still open at ${record.url}`, true);
  return ExitCode.WaitTimeout;
}

/** The session is gone. A review it kept for the next `wait` is still delivered. */
function closedUnsent(session: string): number {
  const stored = claimPendingReview(session);
  if (stored) return deliver(stored.review);
  fail("session_closed", `session ${session} closed without a review being sent`, true);
  return ExitCode.SessionClosedUnsent;
}
