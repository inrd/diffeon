# diffeon

Review a changeset as motion. diffeon opens the diff in your browser and morphs the "before" code
into the "after" code: lines that only shifted glide into place, moved blocks travel visibly,
renamed identifiers cross-fade, and only real deletions and insertions fade out and in.

It is built as a review companion for agent-written changes: a coding agent launches it, can attach
notes and a guided tour, query what changed as JSON, and receive your review comments back as JSON.

![diffeon stepping through an agent's tour: a moved function travels, a rename cross-fades, new lines fade in](docs/demo.gif)

> Status: early development. `diffeon ops`, the review UI, review comments, `wait`, notes, the
> tour, `focus` and watch mode work.

## Install

### Single binary

`diffeon` compiles to one self-contained executable (Bun runtime and the browser UI included), so
the machine that runs it needs neither Bun nor `node_modules`; it needs `git` on the `PATH`.
Build it on the platform you want to run it on (macOS or Linux), with [Bun](https://bun.sh) ≥ 1.1:

```sh
git clone <this repo> && cd diffeon
bun install
bun run install-bin            # builds dist/diffeon and copies it to ~/.local/bin
diffeon --version
```

To install elsewhere, pass a directory (`bun run install-bin /usr/local/bin`) or set
`DIFFEON_INSTALL_DIR`. `bun run build` alone only builds `dist/diffeon`.

`bun run smoke` builds the binary and checks it end to end against a throwaway git repository
(`ops`, the UI bundle, `--watch`, `note`, `focus`, `wait`).

### From source

```sh
git clone <this repo> && cd diffeon
bun install
bun link            # puts `diffeon` on your PATH (runs the TypeScript with Bun)
```

## Usage (humans)

```sh
diffeon                    # working tree vs HEAD
diffeon --staged           # index vs HEAD
diffeon main..feature      # any git revision range
diffeon --watch            # update live as files change
```

In the browser: `j` / `k` next/previous change, Space to play, ← / → to scrub, toggle
morph/classic at any time. The agent's notes show in the sidebar and next to the code; `n` / `p`
step through its tour, then on through the changes no note touches (listed under "Not covered by
notes"), so a tour can't quietly skip something. Leave comments, pick a verdict, press **Send to agent**.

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
  still gets it. An outdated note moves to an "Outdated notes" list and leaves the tour. A tour stop
  on an op is dropped when its lines are no longer a change.
- **Where you are stays put**: the current file and region (when its lines are still part of a
  region; otherwise the nearest one), the playback position and scroll while it is the same region,
  morph/classic choices, the comment box you are typing in, and the focus highlight.
- A review already sent is not changed. After a page reload the draft can't be carried by text any
  more: its comments whose lines no longer fit are marked outdated.

## Usage (agents)

Every command prints stable JSON on stdout, logs on stderr, never prompts, and uses meaningful
exit codes.

```sh
diffeon ops --json                          # detected operations per file, no browser
diffeon --no-open --notes /tmp/diffeon-notes.json  # start a review session, prints {"url","session"}
diffeon note --session <id> --file src/a.ts --line 42 --text "Extracted from b.ts"
diffeon note --session <id> --file src/a.ts --op op-7 --title "Why" --text - < why.md
diffeon note --session <id> --file src/a.ts --op op-3 --claim pure-move --text "Moved, untouched"
diffeon focus --session <id> src/a.ts:42
diffeon wait --session <id> --json          # blocks until the human sends their review
diffeon skill install                       # install the agent skill for your coding agents (below)
```

`note` and `focus` find the newest session of the current repository when `--session` is left out.
Paths are repository-relative, as in the ops JSON (`./` and `../` paths are resolved from the
current directory). Exit codes: 0 ok, 2 bad arguments or an anchor outside the changeset, 4 the
session closed before a review was sent (`wait`), 5 no such session.

A review sent while no `wait` is blocked is kept for the next `wait`, also after the session has
closed: it is saved (owner-only) as `sessions/<id>.review.json` in diffeon's state directory, and
`wait --session <id>` delivers it with exit 0 before reporting the session closed or unknown.
Without `--session`, `wait` delivers the newest such review of the current repository when no
session of it is running. A review is delivered once, then deleted; undelivered ones are deleted
after 7 days.

In a `--watch` session a comment can carry `"outdated": true`: the code it was written on changed
before the review was sent, and its `file` / `side` / `lines` are where it was then (it has no
`op`). Notes the UI shows as outdated carry the same flag.

Use `ops` to check your own claims, e.g. "this is a pure move": a `move` op with an `edit` inside
it means it isn't.

### The agent skill

diffeon ships an agent skill, `diffeon-review`, that teaches an agent the whole loop: check the
detected ops, write a notes file with a title, description, claims and a tour, start the review,
wait for the human's comments and act on them. It also says what makes a tour worth reading
(order by understanding, explain what the diff can't, cover every change that matters).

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
exists. Run it again after upgrading diffeon. Files diffeon did not write are never overwritten or
removed: if one is in the way, `install` writes nothing and says where.

Not every change deserves a review, so nothing happens on its own: ask for one ("present this
with diffeon", or `/diffeon-review` where skills are slash commands). To make it the default
for a project, add a line to its agent instructions (AGENTS.md, CLAUDE.md):

```markdown
When a change is finished and I'm around, present it with the diffeon-review skill.
```

## Development

```sh
bun run dev ops --json     # run the CLI from source, with any arguments
bun test
bun run typecheck
bun run smoke              # build the binary and test it end to end
bun run install-bin        # build and install the binary
bun run demo               # re-record docs/demo.gif (needs Chrome and ffmpeg)
```

See `CLAUDE.md` for architecture and conventions.

## License

MIT, see `LICENSE`.
