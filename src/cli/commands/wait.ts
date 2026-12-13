import { claimPendingReview, isAlive, pruneStaleReviews, readSession, removeSession } from "../../server/sessions.ts";
import type { ReviewDocument } from "../../types/comments.ts";
import { SESSION_ID, type SessionRecord } from "../../types/session.ts";
import { parseArgs, UsageError, type ParsedArgs } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";
import { claimNewestReview, newestSession } from "../session.ts";

export const WAIT_HELP = `usage: diffeon wait [--session <id>] [--json]`;

/**
 * `diffeon wait`: block until the human presses "Send to agent", print the review document, exit 0.
 * Without `--session`, waits on the newest running session of the repository `cwd` is in (any
 * session, outside a repository). Output is always JSON.
 *
 * A review sent while no `wait` was blocked outlives its session (see sessions.ts). `--session`
 * on a session that is no longer running delivers that review before reporting it closed (4) or
 * unknown (5). Without `--session`, when no session of the repository runs, the newest such
 * review of the repository is delivered. Either way it is delivered once.
 */
export async function waitCommand(argv: string[], cwd: string): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv, { flags: ["json"], options: ["session"] });
    if (args.positionals.length || args.rest.length) throw new UsageError(`unexpected argument '${[...args.positionals, ...args.rest][0]}'`);
    const id = args.options.get("session");
    if (id !== undefined && !SESSION_ID.test(id)) throw new UsageError(`--session must be 16 hex characters, got '${id}'`);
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

  log(`waiting for the review of session ${record.session}`);
  let res: Response;
  try {
    // Bun-specific: no client-side timeout, the human takes as long as they take.
    const init = { method: "POST", timeout: false } as RequestInit;
    res = await fetch(`http://127.0.0.1:${record.port}/api/wait?session=${record.session}`, init);
  } catch {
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

/** The session is gone. A review it kept for the next `wait` is still delivered. */
function closedUnsent(session: string): number {
  const stored = claimPendingReview(session);
  if (stored) return deliver(stored.review);
  fail("session_closed", `session ${session} closed without a review being sent`, true);
  return ExitCode.SessionClosedUnsent;
}
