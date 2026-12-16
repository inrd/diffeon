# diffeon

Your coding agent finishes a change and hands you a guided tour of it. diffeon opens the change in
your browser and walks you through it stop by stop, with the agent's explanations next to the code
they are about. You comment on the lines, pick a verdict, and the agent gets your review back as
JSON.

![diffeon stepping through an agent's tour: a moved function travels, a rename cross-fades, new lines fade in](docs/demo.gif)

## The tour

The tour replaces the summary an agent writes at the end of a task: instead of a paragraph in the
chat, you get the explanation anchored to the code, in the order that makes the change easy to
follow.

- **Title and description.** The agent opens with what changed and why, and what to look at
  mostly. It is shown above the code before anything else.
- **Notes in reading order.** Each note is anchored to lines or to one detected change, and says
  what the diff can't: the reason for a choice, a rejected alternative, a risk, where the agent
  wants your judgment. The review opens on the first stop; `n` / `p` step through them.
- **Claims checked against the code.** When a note says its lines are only moved, renamed,
  re-indented or unchanged, diffeon checks that against the operations it detected and shows ✓ or
  ✗. A "pure refactor" that quietly edits a line can't pass.
- **What the tour leaves out.** After the last stop come the changes no note touches, listed under
  "Not covered by notes", so a tour can't quietly skip something.
- **Your comments go back to the agent.** Comment on any line, before or after side, pick a verdict
  (approve, request changes, none), press **Send to agent**. A comment written on a note's lines,
  or while the tour shows it, carries that note's id, so the agent knows which of its explanations
  you are questioning. Happy with it as it is? **Commit & close** approves and tells the agent to
  commit and close the review (shown once an agent has called `diffeon wait`).
- **Running it yourself?** With no agent listening, **Send** keeps your review for the next
  `diffeon wait`, and **Copy** puts it on the clipboard as Markdown (each comment quotes its lines),
  ready to paste into an agent's chat or a PR.

## How code is shown: the morph

Each change is shown as motion from the "before" code to the "after" code, so you see what kind
of change it is, not just red and green lines:

- lines that only shifted glide into place;
- moved blocks travel on an arc to where they landed (and an edit inside a moved block shows as
  an edit there, not as a delete plus an insert);
- a renamed identifier cross-fades at every site at once, in comments and strings too;
- only real deletions and insertions fade out and in.

You step one region at a time and can switch any region to a classic split diff when motion stops
helping.

Code in JavaScript, TypeScript (and TSX), Python, Go, Rust, C, C++, Java and Bash is parsed with
[tree-sitter](https://tree-sitter.github.io/) (the grammars are built into the binary), so renames
inside comments, docstrings and template strings are seen, and a closing brace stays with its own
block. Other files are compared line by line with a simple tokenizer.

## Getting started (with an agent)

1. **Install the binary.** `diffeon` compiles to one self-contained executable (Bun runtime and
   the browser UI included); the machine that runs it only needs `git` on the `PATH`. Build it on
   the platform you run it on (macOS or Linux), with [Bun](https://bun.sh) ≥ 1.1:

   ```sh
   git clone https://github.com/inrd/diffeon.git && cd diffeon
   bun install
   bun run install-bin            # builds dist/diffeon and copies it to ~/.local/bin
   diffeon --version
   ```

   To install elsewhere, pass a directory (`bun run install-bin /usr/local/bin`) or set
   `DIFFEON_INSTALL_DIR`.

2. **Install the agent skill.** The `diffeon-review` skill teaches an agent the whole loop: check
   the detected ops, write a notes file with a title, description, claims and a tour, start the
   review, wait for your comments and act on them, and what makes a tour worth reading.

   ```sh
   diffeon skill install
   ```

   It installs for every coding agent set up on the machine (details in the reference below). Run
   it again after upgrading diffeon.

3. **Opt in per project.** Not every change deserves a review, so nothing happens on its own: ask
   for one ("present this with diffeon", or `/diffeon-review` where skills are slash commands). To
   make it the default for a project, add one line to its agent instructions (AGENTS.md,
   CLAUDE.md):

   ```markdown
   When a change is finished and I'm around, present it with the diffeon-review skill.
   ```

## Using it without an agent

diffeon works on any changeset, with no notes at all:

```sh
diffeon                    # working tree vs HEAD
diffeon --staged           # index vs HEAD
diffeon main..feature      # any git revision range
diffeon --watch            # update live as files change
```

In the browser: `j` / `k` next/previous change, Space to play, ← / → to scrub, toggle
morph/classic at any time. Comments and the verdict still work; `diffeon wait` (or an agent) can
pick them up.

## Reference

### Commands

Every command prints stable JSON on stdout, logs on stderr, and never prompts.

```sh
diffeon [<rev-range> | --staged | --worktree] [--watch] [--no-open] [--port <n>] [--notes <file.json>]
                                            # start a review session, prints {"url","session"}
diffeon ops [<rev-range> ...] --json        # detected operations per file, no browser
diffeon wait [--session <id>] [--timeout 1h] --json
                                            # block until the human sends their review
diffeon note --session <id> --file src/a.ts --line 42 --text "Extracted from b.ts"
diffeon note --session <id> --file src/a.ts --op op-7 --title "Why" --text - < why.md
diffeon focus --session <id> src/a.ts:42    # make the UI jump there
diffeon skill (show | install | status | uninstall) [--agent <a>]...
```

`note` and `focus` find the newest session of the current repository when `--session` is left out.
Paths are repository-relative, as in the ops JSON (`./` and `../` paths are resolved from the
current directory).

Use `ops` to check a claim before making it, e.g. "this is a pure move": a `move` op with an
`edit` inside it means it isn't.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | unexpected internal error |
| 2 | bad arguments, an anchor outside the changeset, or a notes file that doesn't fit it |
| 3 | not in a git repository, or an invalid revision range |
| 4 | `wait`: the session closed before a review was sent |
| 5 | `wait` / `note` / `focus`: no such session |
| 6 | the review server could not start (e.g. `--port` in use) |
| 7 | `wait`: `--timeout` ran out; the session is still open and keeps the review for the next `wait` |

### Formats

- **Notes file** (`--notes`): the title, description, notes, claims and tour. Its format is in the
  skill, with an example: `diffeon skill show`.
- **Review** (`wait`): `{version, session, source, sentAt, verdict, summary, comments[]}`. Each
  comment has `file`, `side` (`before` / `after`), `lines` (1-based, inclusive), `body`, and `op`
  and `note` when it is about a detected change or answers a note. `"action": "commit"` is added
  by **Commit & close** (then the verdict is `approve` and there are no comments). Types:
  `src/types/comments.ts`.
- **Ops** (`ops --json`): per file, the operations (`same`, `shift`, `move`, `edit`, `rename`,
  `delete`, `insert`) with their before and after ranges, a summary per kind, and the classic diff
  line count. Types: `src/types/ops.ts`.

Every document has `"version": 1`; changes to it are additive.

### Reviews sent while no one waits

A review sent while no `wait` is blocked is kept for the next `wait`, also after the session has
closed: it is saved (owner-only) as `sessions/<id>.review.json` in diffeon's state directory, and
`wait --session <id>` delivers it with exit 0 before reporting the session closed or unknown.
Without `--session`, `wait` delivers the newest such review of the current repository when no
session of it is running. A review is delivered once, then deleted; undelivered ones are deleted
after 7 days.

### Watch mode

`diffeon --watch` keeps the open tabs up to date while files change: edits, new and deleted files,
`git add`, commits and checkouts. Bursts of changes are batched (150 ms of quiet, at most 1 s).
Files git ignores (`.gitignore`, `.git/info/exclude`, global excludes) and git's own internals
other than the index and refs don't trigger anything. With `--staged`, only the index counts.
Watching needs the after side to change, so it works with the default (worktree), `--staged`, and
a single revision (`diffeon main --watch`, main vs worktree); a range of two revisions is refused
(exit 2).

What happens to your work when the changeset updates:

- **Comments, notes and tour stops follow their code.** Each keeps its file and side; its lines
  are carried over by a line diff of the old and new text, so a comment on line 40 is on line 43
  after three lines are added above it. A range keeps the lines of it that still exist. Op ids are
  positional, so an anchor's `op` is worked out again from its new lines.
- **Anchors whose code is gone become outdated** (every one of their lines was changed or deleted,
  or the file left the changeset or was renamed). An outdated comment stays in your draft, struck
  through, and is sent with `"outdated": true` and its last known place (no `op`), so the agent
  still gets it. An outdated note moves to an "Outdated notes" list, carries the same flag, and
  leaves the tour. A tour stop on an op is dropped when its lines are no longer a change.
- **Where you are stays put**: the current file and region (when its lines are still part of a
  region; otherwise the nearest one), the playback position and scroll while it is the same region,
  morph/classic choices, the comment box you are typing in, and the focus highlight.
- A review already sent is not changed. After a page reload the draft can't be carried by text any
  more: its comments whose lines no longer fit are marked outdated.

### The agent skill

```sh
diffeon skill install                 # for every coding agent set up on this machine
diffeon skill install --agent codex   # only for this one (repeatable)
diffeon skill status                  # where it is installed, and whether it is current
diffeon skill uninstall
diffeon skill show                    # print it, to read or copy by hand
```

Agents and the folders they load skills from (the same as solilog's): Claude Code
`~/.claude/skills`, Antigravity `~/.gemini/config/skills`, and Codex, Cursor, OpenCode and pi
`~/.agents/skills`. Without `--agent`, `install` picks the agents whose configuration folder
exists. Files diffeon did not write are never overwritten or removed: if one is in the way,
`install` writes nothing and says where.

### Running from source

```sh
git clone https://github.com/inrd/diffeon.git && cd diffeon
bun install
bun link            # puts `diffeon` on your PATH (runs the TypeScript with Bun)
```

## Development

```sh
bun run dev ops --json     # run the CLI from source, with any arguments
bun test
bun run typecheck
bun run build              # build dist/diffeon only
bun run smoke              # build the binary and test it end to end (ops, UI, --watch, note, focus, wait)
bun run install-bin        # build and install the binary
bun run demo               # re-record docs/demo.gif (needs Chrome and ffmpeg)
bun run release minor      # cut a release: CHANGELOG + package.json, commit and tag vX.Y.Z
```

Changes are listed in [CHANGELOG.md](CHANGELOG.md).

See `CLAUDE.md` for architecture and conventions.

## License

MIT, see `LICENSE`.

The colour themes are [Tokyo Night](https://github.com/tokyo-night) by enkia (MIT), with colour
values from [folke/tokyonight.nvim](https://github.com/folke/tokyonight.nvim), and One Dark and One
Light from [navarasu/onedark.nvim](https://github.com/navarasu/onedark.nvim) (MIT).

Parsing uses [web-tree-sitter](https://github.com/tree-sitter/tree-sitter) and the tree-sitter
grammars for JavaScript, TypeScript, Python, Go, Rust, C, C++, Java and Bash, all MIT.
