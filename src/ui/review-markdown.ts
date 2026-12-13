import type { ReviewComment, Verdict } from "../types/comments.ts";

/**
 * The draft review as Markdown, for "Copy as Markdown" (SOL-222): what to paste into an agent's
 * chat or a PR when no `diffeon wait` is there to take the review. Pure, so tests can run it.
 *
 * Each comment quotes the lines it is about, since before lines exist nowhere on disk once the
 * change is made.
 */
export interface MarkdownReview {
  source: { before: string; after: string };
  verdict: Verdict;
  summary: string;
  /** Sorted the way the sidebar shows them. */
  comments: readonly ReviewComment[];
  /** Lines of a file's side (no line ends), or undefined when the file is not in the changeset. */
  lines(file: string, side: "before" | "after"): readonly string[] | undefined;
  /** Title of the agent's note a comment answers, if it still exists. */
  noteTitle(id: string): string | undefined;
}

const VERDICT_TEXT: Record<Verdict, string> = { approve: "Approve", changes_requested: "Changes requested", none: "" };

/** True when there is something to copy: a verdict, an overall comment or a line comment. */
export function hasReview(r: Pick<MarkdownReview, "verdict" | "summary" | "comments">): boolean {
  return r.verdict !== "none" || r.summary.trim() !== "" || r.comments.length > 0;
}

export function reviewMarkdown(r: MarkdownReview): string {
  const out: string[] = [`# Review of ${r.source.before} → ${r.source.after}`];
  if (r.verdict !== "none") out.push(`**Verdict:** ${VERDICT_TEXT[r.verdict]}`);
  if (r.summary.trim()) out.push(r.summary.trim());
  for (const c of r.comments) {
    const range = c.lines.start === c.lines.end ? `${c.lines.start}` : `${c.lines.start}-${c.lines.end}`;
    const tags = [c.side === "before" ? "before the change" : "after the change"];
    if (c.outdated) tags.push("outdated");
    out.push(`## \`${c.file}:${range}\` (${tags.join(", ")})`);
    const title = c.note === undefined ? undefined : r.noteTitle(c.note);
    if (title !== undefined) out.push(`> Re: ${title.replace(/\s*\n\s*/g, " ")}`);
    const text = c.outdated ? undefined : r.lines(c.file, c.side)?.slice(c.lines.start - 1, c.lines.end);
    if (text?.length) out.push(fence(text.join("\n"), c.file));
    out.push(c.body.trim());
  }
  return out.join("\n\n") + "\n";
}

/** A fenced block that the quoted code cannot close early, tagged with the file's extension. */
function fence(code: string, file: string): string {
  const longest = Math.max(0, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length));
  const ticks = "`".repeat(Math.max(3, longest + 1));
  const ext = /\.([A-Za-z0-9]+)$/.exec(file)?.[1] ?? "";
  return `${ticks}${ext}\n${code}\n${ticks}`;
}
