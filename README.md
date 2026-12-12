# diffeon

Review a changeset as motion. diffeon opens the diff in your browser and morphs the "before" code
into the "after" code: lines that only shifted glide into place, moved blocks travel visibly,
renamed identifiers cross-fade, and only real deletions and insertions fade out and in.

It is built as a review companion for agent-written changes: a coding agent launches it, can attach
notes and a guided tour, query what changed as JSON, and receive your review comments back as JSON.

> Status: early development. `diffeon ops`, the review UI, review comments, `wait`, notes, the
> tour and `focus` work; watch mode is not built yet.

## Install

Requires [Bun](https://bun.sh) ≥ 1.1.

```sh
git clone <this repo> && cd diffeon
bun install
bun link            # puts `diffeon` on your PATH
```

A single-file binary (`bun run build` → `dist/diffeon`) is planned for release.

## Usage (humans)

```sh
diffeon                    # working tree vs HEAD
diffeon --staged           # index vs HEAD
diffeon main..feature      # any git revision range
diffeon --watch            # update live as files change
```

In the browser: `j` / `k` next/previous change, Space to play, ← / → to scrub, toggle
morph/classic at any time. The agent's notes show in the sidebar and next to the code; `n` / `p`
step through its tour. Leave comments, pick a verdict, press **Send to agent**.

## Usage (agents)

Every command prints stable JSON on stdout, logs on stderr, never prompts, and uses meaningful
exit codes.

```sh
diffeon ops --json                          # detected operations per file, no browser
diffeon --no-open --notes /tmp/diffeon-notes.json  # start a review session, prints {"url","session"}
diffeon note --session <id> --file src/a.ts --line 42 --text "Extracted from b.ts"
diffeon note --session <id> --file src/a.ts --op op-7 --title "Why" --text - < why.md
diffeon focus --session <id> src/a.ts:42
diffeon wait --session <id> --json          # blocks until the human sends their review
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

Use `ops` to check your own claims, e.g. "this is a pure move": a `move` op with an `edit` inside
it means it isn't.

### Snippet for your AGENTS.md / CLAUDE.md

```markdown
## Reviewing changes with diffeon

After finishing a changeset, check and present it:

1. `diffeon ops --json` and confirm the detected operations match what you intended
   (e.g. a refactor you call a pure move should show `move` ops with no `edit` inside).
2. Write a notes file **outside the repository** (e.g. `/tmp/diffeon-notes.json`; inside it, the file
   would show up in the review as a changed file) explaining the non-obvious parts:
   `{"version":1,"notes":[{"id":"why","file":"src/a.ts","lines":{"start":10,"end":14},"title":"…","body":"markdown","author":"…"}],"tour":["why",{"file":"src/a.ts","op":"op-3"}]}`.
   A note is anchored by `lines` (1-based, inclusive, on the `after` side unless `"side":"before"`)
   or by `op` (an op id from `diffeon ops`); `tour` lists note ids or ops in reading order.
3. `diffeon --no-open --notes /tmp/diffeon-notes.json` and give the printed `url` to the user.
4. `diffeon wait --session <session> --json` and act on the returned `comments` and `verdict`.
   A non-zero exit means the user closed the review without sending.
```

## Development

```sh
bun test
bun run typecheck
```

See `CLAUDE.md` for architecture and conventions.

## License

MIT, see `LICENSE`.
