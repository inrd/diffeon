import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { repoRoot } from "../git/changeset.ts";
import { claimPendingReview, isAlive, listPendingReviews, listSessions, removeSession, type StoredReview } from "../server/sessions.ts";
import type { SessionRecord } from "../types/session.ts";

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** The newest live session for the repository at `cwd` (any session outside one); stale records are cleaned up on the way. */
export function newestSession(cwd: string): SessionRecord | null {
  const root = repoRoot(cwd);
  for (const r of listSessions()) {
    if (!isAlive(r)) {
      removeSession(r.session);
      continue;
    }
    if (root === null || real(r.root) === real(root)) return r;
  }
  return null;
}

/**
 * Claims the newest pending review left by a session of the repository at `cwd` (of any session,
 * outside one). Only called when no session of that repository is running.
 */
export function claimNewestReview(cwd: string): StoredReview | null {
  const root = repoRoot(cwd);
  for (const p of listPendingReviews()) {
    if (root !== null && real(p.root) !== real(root)) continue;
    const r = claimPendingReview(p.session);
    if (r) return r;
  }
  return null;
}

/**
 * A path the agent typed, as the changeset names it. Paths in the changeset are relative to the
 * repository root, so a plain `src/a.ts` is taken as is, from any directory. An absolute path, or
 * one starting with `./` or `../`, is resolved from `cwd` and made relative to the root.
 */
export function changesetPath(p: string, cwd: string, root: string): string {
  const fromCwd = isAbsolute(p) || /^\.\.?([/\\]|$)/.test(p);
  if (!fromCwd) return p.replaceAll("\\", "/");
  return relative(real(root), resolve(real(cwd), p)).split(sep).join("/");
}
