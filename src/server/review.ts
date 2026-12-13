import { ACTIONS, REVIEW_LIMITS, VERDICTS, type ReviewAction, type ReviewComment, type ReviewDraft, type Side, type Verdict } from "../types/comments.ts";
import type { FileOps } from "../types/ops.ts";

/**
 * Checks a review draft from the browser against the changeset (and a comment's `note` against the
 * session's note ids). Returns the cleaned draft (unknown
 * fields dropped) or a reason it was refused. The browser is trusted to be ours, but the agent
 * acts on this JSON, so nothing malformed gets through.
 */
export function parseReviewDraft(raw: unknown, files: readonly FileOps[], noteIds: ReadonlySet<string> = new Set()): ReviewDraft | string {
  if (!isObject(raw)) return "review must be an object";
  const { verdict, summary, comments, action } = raw;
  if (typeof verdict !== "string" || !VERDICTS.includes(verdict as Verdict)) return `verdict must be one of ${VERDICTS.join(", ")}`;
  if (typeof summary !== "string") return "summary must be a string";
  if (summary.length > REVIEW_LIMITS.text) return "summary is too long";
  if (!Array.isArray(comments)) return "comments must be an array";
  if (comments.length > REVIEW_LIMITS.comments) return "too many comments";
  if (action !== undefined) {
    // "Commit & close" must not be ambiguous: the agent commits without asking.
    if (typeof action !== "string" || !ACTIONS.includes(action as ReviewAction)) return `action must be one of ${ACTIONS.join(", ")}`;
    if (verdict !== "approve") return `action ${action} needs the verdict approve`;
    if (comments.length) return `action ${action} cannot be sent with line comments`;
  }
  const byPath = new Map(files.map((f) => [f.path, f]));
  const out: ReviewComment[] = [];
  for (const [i, c] of comments.entries()) {
    const at = `comments[${i}]`;
    if (!isObject(c)) return `${at} must be an object`;
    if (c.note !== undefined && (typeof c.note !== "string" || !noteIds.has(c.note))) return `${at}.note is not the id of a note of this session`;
    const note = typeof c.note === "string" ? { note: c.note } : {};
    if (c.outdated !== undefined) {
      const o = outdated(c, at);
      if (typeof o === "string") return o;
      out.push({ ...o, ...note });
      continue;
    }
    const f = typeof c.file === "string" ? byPath.get(c.file) : undefined;
    if (!f) return `${at}.file is not a file of this changeset`;
    if (c.side !== "before" && c.side !== "after") return `${at}.side must be before or after`;
    const side: Side = c.side;
    const lines = c.lines;
    const count = f[side].lines;
    if (!isObject(lines) || !isLine(lines.start) || !isLine(lines.end) || lines.start > lines.end || lines.end > count)
      return `${at}.lines must be a range inside the ${side} side (1..${count})`;
    if (c.op !== undefined && (typeof c.op !== "string" || !f.ops.some((o) => o.id === c.op))) return `${at}.op is not an op of ${f.path}`;
    if (typeof c.body !== "string" || c.body.trim() === "") return `${at}.body must be a non-empty string`;
    if (c.body.length > REVIEW_LIMITS.text) return `${at}.body is too long`;
    const comment: ReviewComment = { file: f.path, side, lines: { start: lines.start, end: lines.end }, body: c.body };
    if (typeof c.op === "string") comment.op = c.op;
    out.push({ ...comment, ...note });
  }
  const draft: ReviewDraft = { verdict: verdict as Verdict, summary, comments: out };
  if (action !== undefined) draft.action = action as ReviewAction;
  return draft;
}

/**
 * A comment whose lines left the changeset while watch mode updated it (ReviewComment.outdated):
 * its anchor is where it was in an earlier version, so only its shape is checked.
 */
function outdated(c: Record<string, unknown>, at: string): ReviewComment | string {
  if (c.outdated !== true) return `${at}.outdated must be true when present`;
  if (typeof c.file !== "string" || c.file === "" || c.file.length > 4096) return `${at}.file must be a path`;
  if (c.side !== "before" && c.side !== "after") return `${at}.side must be before or after`;
  const lines = c.lines;
  if (!isObject(lines) || !isLine(lines.start) || !isLine(lines.end) || lines.start > lines.end) return `${at}.lines must be a line range`;
  if (c.op !== undefined) return `${at}.op is not allowed on an outdated comment`;
  if (typeof c.body !== "string" || c.body.trim() === "") return `${at}.body must be a non-empty string`;
  if (c.body.length > REVIEW_LIMITS.text) return `${at}.body is too long`;
  return { file: c.file, side: c.side, lines: { start: lines.start, end: lines.end }, body: c.body, outdated: true };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isLine = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
