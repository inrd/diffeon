import type { LineRange } from "./ops.ts";
import type { FormatVersion } from "./version.ts";

/**
 * Comments format, version 1: the human's review, sent from the UI with "Send to agent" and
 * printed by `diffeon wait`. Changes after milestone 3 must be additive.
 *
 * Conventions are the ops format's: lines are 1-based and ranges are inclusive.
 */

/** Which text a comment's lines refer to: the file before the change or after it. */
export type Side = "before" | "after";

export type Verdict = "approve" | "changes_requested" | "none";

export const VERDICTS: readonly Verdict[] = ["approve", "changes_requested", "none"];

/**
 * What the human asks the agent to do next, beyond reading the review. `commit`: commit the change
 * as it is, then stop the `diffeon` process of this session. Added with SOL-215.
 */
export type ReviewAction = "commit";

export const ACTIONS: readonly ReviewAction[] = ["commit"];

export interface ReviewComment {
  /** Path of the file in the changeset (its `path` in the ops; the new path for a renamed file). */
  file: string;
  side: Side;
  lines: LineRange;
  /** Id of the op the comment is about (`op-<n>` of that file's ops), when there is one. */
  op?: string;
  /** Markdown. Never empty. */
  body: string;
  /**
   * Id of the agent's note the comment answers (a note of the session's `--notes` or
   * `diffeon note`), when it was written on that note's lines or while the tour showed it. Lets the
   * agent tell which of its explanations or claims is being questioned. Added with SOL-213.
   */
  note?: string;
  /**
   * Set when watch mode updated the changeset after the comment was written and its lines no longer
   * exist (their file left the changeset, or every commented line was changed or deleted). `file`,
   * `side` and `lines` then say where it was, in an earlier version of the changeset, and `op` is
   * absent. Added in milestone 5.
   */
  outdated?: true;
}

/** What the browser sends; the server stamps it into a ReviewDocument. */
export interface ReviewDraft {
  verdict: Verdict;
  /** Overall free text. May be empty. */
  summary: string;
  comments: ReviewComment[];
  /**
   * Set by the "Commit & close" button (SOL-215). A review with an action always has
   * `verdict: "approve"` and no comments; `summary` may say how to commit (the message, what to
   * leave out). Absent on a plain "Send".
   */
  action?: ReviewAction;
}

/** What `diffeon wait` prints on stdout. */
export interface ReviewDocument extends ReviewDraft {
  version: FormatVersion;
  session: string;
  /** What was compared, as in the ops document. */
  source: { before: string; after: string };
  /** ISO 8601. */
  sentAt: string;
}

/** Limits the server enforces on a draft. */
export const REVIEW_LIMITS = {
  comments: 1000,
  /** Characters, per comment body and for the summary. */
  text: 64 * 1024,
} as const;
