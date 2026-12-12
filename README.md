# diffeon

Review a changeset as motion. diffeon opens the diff in your browser and morphs the "before" code
into the "after" code: lines that only shifted glide into place, moved blocks travel visibly,
renamed identifiers cross-fade, and only real deletions and insertions fade out and in.

It is built as a review companion for agent-written changes: a coding agent launches it, can attach
notes and a guided tour, query what changed as JSON, and receive your review comments back as JSON.

> Status: early development. `diffeon ops` and the review UI work; review comments, `wait`,
> notes and watch mode are not built yet.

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
morph/classic at any time. Leave comments, pick a verdict, press **Send to agent**.

## Usage (agents)

Every command prints stable JSON on stdout, logs on stderr, never prompts, and uses meaningful
exit codes.

```sh
diffeon ops --json                          # detected operations per file, no browser
diffeon --no-open --notes notes.json        # start a review session, prints {"url","session"}
diffeon note --session <id> --file src/a.ts --line 42 --text "Extracted from b.ts"
diffeon focus --session <id> src/a.ts:42
diffeon wait --session <id> --json          # blocks until the human sends their review
```

Use `ops` to check your own claims, e.g. "this is a pure move": a `move` op with an `edit` inside
it means it isn't.

### Snippet for your AGENTS.md / CLAUDE.md

```markdown
## Reviewing changes with diffeon

After finishing a changeset, check and present it:

1. `diffeon ops --json` and confirm the detected operations match what you intended
   (e.g. a refactor you call a pure move should show `move` ops with no `edit` inside).
2. Write `notes.json` (`{"version":1,"notes":[...],"tour":[...]}`) explaining the non-obvious parts.
3. `diffeon --no-open --notes notes.json` and give the printed `url` to the user.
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
