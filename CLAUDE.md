# diffeon

CLI that coding agents launch to show a changeset to a human as an animated morph in the browser
(before → after: shifted lines glide, moved blocks travel on an arc, renames cross-fade, real
deletions/insertions fade). Agents can annotate, query detected ops as JSON, and get the human's
review comments back as JSON.

`docs/poc/index.html` is the reference for v1 engine behaviour. Read it; don't copy it as-is.

## Hard constraints

- **Bun** for everything: runtime, bundler, `bun test`, `bun build --compile` for the release binary.
- **TypeScript `strict: true`** everywhere. No `any` escape hatches without a comment saying why.
- **Front end:** vanilla TS, no UI framework, no CSS framework. Canvas 2D for code; plain DOM for
  panels, notes, comment boxes.
- **Dependencies:** allowed: `web-tree-sitter` + needed grammars. **Any other runtime dependency
  needs approval before it is added.** Dev deps for tests/types are fine.
- **Agent-friendly CLI:** stable JSON on stdout, logs only on stderr, meaningful exit codes, never
  prompt interactively, `--no-open`, `--port`.
- Linux + macOS. Don't break Windows on purpose (use `node:path`, no shell-outs that assume sh
  where avoidable).

## Architecture (strict layering, imports only point downward)

```
src/
  engine/    pure: (before, after, language?) -> FileOps. No I/O, no DOM.
  timeline/  pure: (FileOps, t ∈ [0,1]) -> FrameState (per glyph: x, y, opacity, style).
  render/    browser only: FrameState -> Canvas 2D.
  ui/        browser only: panels, navigation, notes, comments.
  server/    Bun.serve + WebSocket: serves UI, pushes updates, receives comments.
  git/       reads changesets: file list + full before/after contents.
  syntax/    tree-sitter: loads the embedded grammars, turns syntax trees into the engine's tokens.
  cli/       argument parsing and commands.
  types/     shared, versioned data formats (Ops, Notes, Comments). Pure types.
test/
  fixtures/<case>/{before,after}.<ext> + expected ops snapshot.
```

- `engine` and `timeline` never import from `render`, `ui`, `server`, `git`, `syntax`, `cli`, and
  never touch I/O, DOM, `Bun.*` or `process`. They must run under `bun test` with no browser.
- `syntax` is server-side only (never in the browser bundle): the engine gets its tokens as data
  (`DiffOptions.tokens`), and the browser gets the same tokens with each file (`ReviewFile.tokens`),
  since token ops point at them.
- The browser receives Ops and computes frames with the same `timeline` code the tests use.
- `timeline` is a pure function of `t`; no hidden animation state. Playback = advancing `t`.
  `planMorph(before, after, diff)` is computed once, then `frame(plan, t)` is called per frame.
  x is in visual columns (tabs expanded), y in 0-based lines.
- Animation timing lives in one config object.

## CLI (v1)

| Command | Behaviour |
|---|---|
| `diffeon [<rev-range> \| --staged \| --worktree]` | start server, open browser, print `{url, session}`. Default: worktree vs HEAD. |
| `diffeon ops [<range>…] --json` | print ops for every changed file. No server. |
| `diffeon wait [--session <id>] [--timeout <d>] --json` | block until "Send to agent", print comments, exit 0; distinct non-zero if session closes unsent or the timeout runs out. |
| `diffeon note [--session <id>] --file <p> (--line <n>[-<m>] \| --op <id>) --text <md \| ->` | add a note live. Also `--side`, `--title`, `--author`, `--id`. |
| `diffeon focus [--session <id>] <path>[:<line>] [--side before\|after]` | jump the UI. |
| `diffeon skill (show \| install \| status \| uninstall) [--agent <a>]…` | the `diffeon-review` agent skill (`src/cli/skill/SKILL.md`, embedded in the binary), installed for the same agents and folders as solilog's. |
| `--watch`, `--notes <file.json>`, `--no-open`, `--port <n>` | flags. |

Exit codes are defined once in `src/cli/exit-codes.ts`; keep them stable.

## Data formats

Types first (in `src/types/`), JSON derived from them. Every top-level document has `"version": 1`.
Once milestone 1 ships, changes are additive only; breaking changes bump `version`.

- **Ops** (per file): `ops[]` with `kind` ∈ `same | shift | move | edit | rename | delete | insert`,
  before range, after range, token sub-ops for `edit`; `rename` groups every site of one identifier
  swap. Plus `summary` (counts per kind) and `classicDiffLines` for comparison.
- **Notes/tour** (agent → diffeon): `notes[]` anchored to file + line range or op id, with `title`,
  `body` (markdown), `author`, optional `claim` (`unchanged | whitespace-only | pure-move | rename`)
  that the server checks against the ops (`check` on the resolved note); optional `tour[]` of
  note/op ids; optional top-level `title` and `description` (markdown) of the whole changeset.
- Ops v1 semantics (defined in `src/types/ops.ts`, keep them stable):
  - Lines are 1-based, columns are 1-based character offsets, ranges are inclusive.
  - `same` means identical text that stayed in order (line numbers may differ).
  - `shift` means stayed in order with the same tokens and only whitespace or line breaks changed.
    That covers re-indentation and pure reflow splits/merges.
  - `edit` holds `pairs[]` with token ops. Splits and merges are pairs with `shape`.
  - Edits, deletes and inserts inside a moved block are child ops (`parent` = move id), and the move
    then has `pure: false`.
  - Top-level ops partition both sides. `rename` has no ranges, only `sites`.
  - The ops JSON carries no file text: the browser gets texts and ops separately.
- **Comments** (human → agent): `comments[]` with file, line range + side (`before`/`after`),
  optional op id, optional `note` (id of the agent's note it answers), `body`, `outdated` when
  watch mode removed its lines; overall `verdict` ∈ `approve | changes_requested | none`, free
  text (`summary`), and optional `action: "commit"` from "Commit & close" (always an approval with
  no comments: the agent commits without asking, then stops the session's `diffeon`).

## Engine

v1 (port + harden the POC):
1. Anchor unchanged non-trivial lines with a real line diff (Myers/histogram). Trivial = blank or
   lone brace.
2. Pair leftover lines by token Dice similarity *inside changed regions*; exact-match moves via hash
   lookup across the file. Tie-break by position and neighbourhood. Trivial lines follow their block.
3. Weighted LIS over pairs → stayed-in-place spine; off-spine pairs are moves, grouped into blocks.
4. Token LCS within paired lines; single word→word of the same kind = swap; same swap at ≥ 2 sites
   = rename.
Must also: handle line split/merge, pluggable tokenizer with a generic fallback, CRLF, 5,000-line
file well under 1 s.

Tunables are `PAIRING` (`engine/pair.ts`) and `MOVES` (`engine/assemble.ts`). A lone moved line
that is short or also edited is reported as delete + insert, not as a move.

v2 (milestone 6): files with a shipped grammar (`src/syntax/index.ts`: JS, TS, TSX, Python, Go,
Rust, C, C++, Java, Bash) are tokenized from a tree-sitter tree. Comments and string text split into
words, so a rename there is a swap like any other; code inside strings (`${x}`) is code. The tree
also says which line opens the block a lone `}` closes, so that line follows its own block. Other
files, or a grammar that fails to load or parse, use the line tokenizer. The ops then carry
`syntax` (the grammar). The same text can tokenize differently on each side when one file has a
parse error elsewhere: a `same` op is matched by position, not by token.

## UI

Canvas text, HiDPI. Phases: deletions fade out → travel (moves on an arc) → insertions fade in.
Step one hunk/region at a time (`j`/`k`, Space play, arrows scrub); whole-file morph only for small
files. Classic split/unified fallback per region when motion stops helping; user toggle anytime.
The classic view folds long unchanged runs and has a line wrap mode.
Sidebar: files, per-file op summary, agent notes and tour, the changes no note or tour stop
covers, "Send to agent" + verdict, "Copy" (the review as Markdown), and "Commit & close" (only
once a `diffeon wait` has called the session: run by hand, nobody would commit). The
changeset's title and description show above the code. Colour themes live in `render/theme.ts`
(picker in the UI). Honour `prefers-reduced-motion`.

## Testing (how you verify your work)

- `bun test` must pass before any step is called done. `bun run typecheck` too.
- Snapshot tests: each `test/fixtures/<case>/` → expected ops JSON. Required cases: pure move, move +
  edit inside, rename across many sites, repetitive near-identical lines, line split/merge, full
  function rewrite, whitespace/indent-only, empty → content, content → empty, CRLF, 5,000-line perf
  (time budget).
- Snapshots are `test/fixtures/<case>/expected.json`. After an intended engine change, run
  `UPDATE_FIXTURES=1 bun test`, then review the JSON diff. Never regenerate them blindly.
- `test/helpers/invariants.ts` checks the structural guarantees. The fuzz test runs it, plus the
  timeline round-trip, on random mutations of every fixture. Keep both passing.
- Timeline tests: for every fixture, FrameState at t=0 reproduces before exactly and at t=1 after
  exactly (positions + visible glyphs).
- CLI tests: run commands against a temporary git repo created in the test; assert JSON output.

## Commands

```sh
bun install
bun test
bun run typecheck
UPDATE_FIXTURES=1 bun test              # regenerate expected.json snapshots
bun run dev ops --json                  # run from source (inside some git repo)
bun run build                           # single binary in dist/
bun run install-bin [<dir>]             # build + copy to ~/.local/bin (or <dir>)
bun run smoke                           # build and test the compiled binary (not part of bun test)
bun run demo                            # re-record docs/demo.gif (needs Chrome + ffmpeg)
bun run release <patch|minor|major|x.y.z> [--dry-run]   # cut a release (see Releases)
```

## Releases

- The CLI version lives only in `package.json` (`src/cli/version.ts` reads it; `diffeon --version`
  prints it). It is semver and separate from `FORMAT_VERSION`, the JSON documents' `"version": 1`.
- Pre-1.0: `minor` for new features or a behaviour change, `patch` for fixes only.
- User-visible changes go under `## [Unreleased]` in `CHANGELOG.md` in the same commit as the
  change (Added / Changed / Fixed / Removed). Agent-facing changes (CLI, JSON, skill) count.
- `bun run release <level>` (clean tree only): moves the Unreleased notes under the new version,
  bumps `package.json`, runs typecheck + tests, commits `Release vX.Y.Z` and tags `vX.Y.Z`. It never
  pushes, and only runs when the user asks for a release.

## Plans and roadmap

Milestones, follow-ups and decisions live in solilog under the `diffeon` label (mapped to this
folder), not in the repo: `solilog where --json` for the decisions, `solilog issue ls --here` for
the issues. File new follow-ups there too.

## Presenting a change for review

Changes to this repo are presented to the user with diffeon itself, just before
`solilog issue request-review`, and only when the user is present to answer (`diffeon wait`
blocks). In unattended runs, skip it and say so in the handoff note.

How to present (checking ops, writing the notes file and tour, starting the review, waiting for
it) is the `diffeon-review` skill: follow it. If it isn't loaded, read it with `diffeon skill
show` (or `src/cli/skill/SKILL.md`). Keep that file up to date when the notes format, the review
JSON or the commands change.

Before starting the review, install the latest build with `bun run install-bin` (once `bun test`
and `bun run typecheck` pass), then present with the `diffeon` on `PATH`. The review then runs the
change itself, so the user sees what it adds (a new theme, a new panel). If the install fails, say
so and stop: don't present with an older build or `bun run dev`.
