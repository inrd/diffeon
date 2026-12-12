import { isAlive, readSession, removeSession } from "../../server/sessions.ts";
import type { SessionRecord } from "../../types/session.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, type ErrorCode } from "../io.ts";
import { newestSession } from "../session.ts";

/**
 * Shared by `note` and `focus`: find the running session (by id, else the newest one of this
 * repository) and post a JSON request to it. Every failure is reported here; the caller only gets
 * the parsed answer or an exit code.
 */

/** The session to talk to, or the exit code when there is none. */
export function liveSession(id: string | undefined, cwd: string): SessionRecord | number {
  if (id === undefined) {
    const r = newestSession(cwd);
    if (r) return r;
    fail("session_not_found", "no running diffeon session for this repository; pass --session <id>", true);
    return ExitCode.SessionNotFound;
  }
  const r = readSession(id);
  if (r && isAlive(r)) return r;
  if (r) removeSession(id);
  fail("session_not_found", r ? `session ${id} is no longer running` : `no session ${id}`, true);
  return ExitCode.SessionNotFound;
}

/** Posts `body` to `/api/<endpoint>`. A 400 is the request's fault (exit 2); no answer means the session is gone (exit 5). */
export async function post<T>(r: SessionRecord, endpoint: "note" | "focus", body: unknown, invalid: ErrorCode): Promise<T | number> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${r.port}/api/${endpoint}?session=${r.session}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return gone(r);
  }
  if (res.status === 200) {
    try {
      return (await res.json()) as T;
    } catch {
      return gone(r);
    }
  }
  if (res.status === 400) {
    let message = "refused by the session";
    try {
      message = ((await res.json()) as { error: { message: string } }).error.message;
    } catch {
      // Keep the generic message.
    }
    fail(invalid, message, true);
    return ExitCode.Usage;
  }
  // 404 / 403: whatever answers on that port now is not this session.
  return gone(r);
}

function gone(r: SessionRecord): number {
  if (!isAlive(r)) removeSession(r.session);
  fail("session_not_found", `session ${r.session} is not answering; it has probably ended`, true);
  return ExitCode.SessionNotFound;
}
