---
name: diffeon-review
description: >-
  Present a finished change to the user with diffeon: an animated before → after review in the
  browser, with a guided tour of your notes, that returns the user's comments and verdict as JSON.
  Use when the user asks to review, show, walk through or present changes with diffeon, or when
  the project's agent instructions say to present changes with diffeon (or with this skill).
metadata:
  managed-by: diffeon
---

# Presenting a change with diffeon

diffeon shows a changeset as a morph (moved code travels, renames cross-fade, only real deletions
and insertions fade) and lets you guide the user through it with notes. The user reads your tour,
comments on lines, and sends a verdict back to you.

The tour replaces the summary you would write at the end of a task: put the explanation next to
the code it is about, in the order that makes the change easy to follow.

## When

- Only when the user is there to answer: `diffeon wait` blocks until they send a review. In an
  unattended run, skip the review and say so in your handoff.
- When the change is finished and its checks pass. Don't present work in progress unless asked.
- For a one-line change, ask whether they want a review rather than starting one.

## Steps

1. **Check what diffeon sees.** Run `diffeon ops --json` (same revision arguments as the review)
   and compare the detected ops with what you are about to claim. A refactor you call a pure move
   should show `move` ops with `pure: true`; a rename should show a `rename` op and no other edits
   on those lines. If they disagree, the code or your understanding is wrong: fix that first.
2. **Write the notes file** (format below) **outside the repository**, in a temporary directory
   of your own (inside the repo it shows up as a changed file; a shared path collides with other
   sessions).
3. **Start the review:** `diffeon --no-open --notes <file>`, in the background. It prints
   `{"url", "session"}` on stdout. Read stderr: a `warning:` line means a claim does not hold (fix
   the note or the code, then restart). Use the same revision arguments as in step 1 (`--staged`,
   `HEAD~2..HEAD`, …; the default is the worktree against `HEAD`).
4. **Give the user the `url`, in your own message, before you wait.** The browser does not open
   (`--no-open`) and the user does not see your tool output, so this message is the only way they
   find the review. Write the full `url` as text, then call `diffeon wait` as a separate step:
   don't start the review and wait in one command or one batch of calls, since `wait` blocks until
   the user has sent the review they can't find.
5. **Wait for the review:** `diffeon wait --session <session> --json`, right after giving the
   `url`: the UI offers "Commit & close" only once a `wait` has called. Act on `comments` (each has
   `file`, `side`, `lines`, `body`, and `note` when it answers one of your notes) and on `verdict`
   (`approve`, `changes_requested` or `none`) with the free-text `summary`. Exit code 4 means the
   user closed the review without sending. Stop the `diffeon` process you started when done.
6. **`"action": "commit"`** means the user pressed "Commit & close": the change is approved as it
   is (the review then has `verdict: "approve"` and no comments). Commit it without asking again,
   following the project's commit conventions, then stop the `diffeon` process. A non-empty
   `summary` says how to commit (the message wording, what to leave out): follow it; if it asks
   for anything beyond the commit itself, ask the user before committing.

While the review is open you can add a note (`diffeon note --session <id> --file <path> --line
<n>[-<m>] --text <markdown>`) or make the UI jump somewhere (`diffeon focus --session <id>
<path>:<line>`), for example to answer a question the user asks in chat.

## Writing a good tour

- **Open with what and why.** `title` is the change in a few words; `description` says in a short
  paragraph what changed and why, and what the user should mostly look at. It is shown above the
  code before anything else.
- **Order by understanding, not by file.** Start with the change that explains the others (the new
  type, the core fix, the new API), then its callers, then tests and docs. The tour opens on its
  first stop.
- **Say what the diff can't.** The reason for a choice, the alternative you rejected, an edge case,
  a risk, what you could not verify, where you want the user's judgment. Don't restate the code.
  A few sentences per note; one idea per note.
- **Cover every change that matters.** After the last stop the user is shown every move, edit,
  insertion or deletion that no note touches, under "Not covered by notes". Anything left there
  should be obvious on its own; say so in the description if a whole area needs no comment.
- **Claim what you can.** When a note says its lines are only moved, renamed, re-indented or
  unchanged, add a `claim`: diffeon checks it against the detected ops and shows the user ✓ or ✗.
  A ✗ costs the whole tour its credibility: fix the note or the code instead.
- **Anchor precisely.** Use `op` (an id from `diffeon ops`) for a single change; use `lines` for a
  span across several changes or for unchanged code you want to point at. Lines are on the `after`
  side unless you give `"side": "before"` (needed for deleted code).
- **Op stops need no words.** A tour entry `{"file", "op"}` shows a change without a note, for
  changes that speak for themselves but belong in the reading order.

## Notes file format

```json
{
  "version": 1,
  "title": "Extract the retry policy",
  "description": "Moves the retry loop out of `fetchAll` into `RetryPolicy` so uploads can share it.\n\nBehaviour is unchanged except that uploads now retry too.",
  "notes": [
    {
      "id": "policy",
      "file": "src/net/retry.ts",
      "lines": { "start": 1, "end": 40 },
      "title": "The new policy",
      "body": "Same backoff as before. **Jitter is new**: without it, parallel uploads retried in lockstep.",
      "author": "<your name>"
    },
    {
      "id": "moved",
      "file": "src/net/fetch.ts",
      "op": "op-4",
      "body": "The old loop, now calling the policy.",
      "claim": { "kind": "pure-move" }
    }
  ],
  "tour": ["policy", "moved", { "file": "src/upload.ts", "op": "op-2" }]
}
```

- `notes[]`: `file` (repository-relative), `lines` (1-based, inclusive) and/or `op`, optional
  `side` (`after` by default), `title`, `body` (markdown, required), `author`, `id` (letters,
  digits, `.`, `_`, `-`; generated when missing), `claim`.
- Markdown in a `body` and the `description`: paragraphs (single line breaks are kept), `-` and
  `1.` lists, fenced code, `#` headings, `>` quotes, `code`, **bold**, *italic*, and
  `[links](https://…)`. HTML, tables and images show as plain text. Titles are inline only.
- `claim.kind`: `unchanged` (identical text), `whitespace-only` (re-indented or re-wrapped),
  `pure-move` (moved, tokens untouched), `rename` (only an identifier swap, which also covers the
  same word in comments and strings of parsed languages; optional `from` and `to`).
- `tour[]`: note ids and `{"file", "op"}` stops, in reading order. Notes left out of the tour are
  still shown, after it.
- A file that does not fit the changeset is refused with a reason on stderr and exit code 2.
