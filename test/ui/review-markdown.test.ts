import { describe, expect, test } from "bun:test";
import type { ReviewComment } from "../../src/types/comments.ts";
import { hasReview, reviewMarkdown, type MarkdownReview } from "../../src/ui/review-markdown.ts";

const files: Record<string, { before: string[]; after: string[] }> = {
  "src/a.ts": { before: ["let x = 1;", "let y = 2;"], after: ["const x = 1;", "const y = 2;", "const z = 3;"] },
  "notes.md": { before: ["```js", "x", "```"], after: [] },
};

const base: MarkdownReview = {
  source: { before: "HEAD", after: "worktree" },
  verdict: "none",
  summary: "",
  comments: [],
  lines: (file, side) => files[file]?.[side],
  noteTitle: (id) => (id === "why" ? "Why const\neverywhere" : undefined),
};

const c = (over: Partial<ReviewComment>): ReviewComment => ({ file: "src/a.ts", side: "after", lines: { start: 1, end: 1 }, body: "ok", ...over });

describe("review as Markdown", () => {
  test("nothing to copy until there is a verdict, an overall comment or a line comment", () => {
    expect(hasReview(base)).toBe(false);
    expect(hasReview({ ...base, summary: "  \n" })).toBe(false);
    expect(hasReview({ ...base, summary: "x" })).toBe(true);
    expect(hasReview({ ...base, verdict: "approve" })).toBe(true);
    expect(hasReview({ ...base, comments: [c({})] })).toBe(true);
  });

  test("heading, verdict, summary, then each comment with the lines it quotes", () => {
    const md = reviewMarkdown({
      ...base,
      verdict: "changes_requested",
      summary: " Almost there. \n",
      comments: [c({ side: "before", lines: { start: 1, end: 2 }, body: "why let?" }), c({ lines: { start: 3, end: 3 }, body: " drop z ", note: "why" })],
    });
    expect(md).toBe(
      [
        "# Review of HEAD → worktree",
        "**Verdict:** Changes requested",
        "Almost there.",
        "## `src/a.ts:1-2` (before the change)",
        "```ts\nlet x = 1;\nlet y = 2;\n```",
        "why let?",
        "## `src/a.ts:3` (after the change)",
        "> Re: Why const everywhere",
        "```ts\nconst z = 3;\n```",
        "drop z",
      ].join("\n\n") + "\n",
    );
  });

  test("a fence the quoted code can't close; outdated comments and unknown notes quote nothing", () => {
    const md = reviewMarkdown({
      ...base,
      comments: [c({ file: "notes.md", side: "before", lines: { start: 1, end: 3 } }), c({ file: "gone.ts", outdated: true, note: "deleted" })],
    });
    expect(md).toContain("````md\n```js\nx\n```\n````");
    expect(md).toContain("## `gone.ts:1` (after the change, outdated)\n\nok\n");
    expect(md).not.toContain("Re:");
  });
});
