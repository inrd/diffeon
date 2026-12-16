# Changelog

What changed in each release of the `diffeon` CLI. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). The CLI version (`diffeon --version` → `diffeon`) is
separate from the version of the JSON documents (`"version": 1`), which only changes on a breaking
format change.

## [Unreleased]

## [0.2.0] - 2026-12-16

### Added

- `diffeon wait --timeout <duration>` (`90s`, `30m`, `2h`): gives up with exit code 7 and leaves
  the session open, so a forgotten background `wait` doesn't run forever. A review sent later is
  kept for the next `wait`.

### Changed

- "Commit & close" now closes the review's browser tab once the agent has the review (when the
  browser allows it; otherwise the page says to close it).

### Fixed

- `j` / `n` on the last step and `k` / `p` on the first now do nothing, instead of showing that
  step again and replaying its morph.
- The `diffeon-review` skill now has agents run `diffeon wait` in the background and end their
  turn with the review URL, the only message the user is sure to see. The URL written before a
  blocking `wait` was often folded away with the tool calls, so the user couldn't find the
  review. The skill also lets the browser open, unless the agent runs on another machine.
- The changeset description uses more of a large screen: wider lines and a taller box, while the
  code keeps about 600px.

## [0.1.0] - 2026-12-13

First release.

### Added

- `diffeon [<rev-range> | --staged | --worktree]`: the review UI in the browser, an animated
  before → after morph where shifted lines glide, moved blocks travel on an arc, renames cross-fade
  and real deletions and insertions fade. Steps one changed region at a time, with a classic
  split/unified view (folded unchanged runs, line wrap) as a fallback and a toggle.
- Engine: line anchoring, similarity pairing inside changed regions, move detection, token-level
  edits, renames across sites, line splits and merges, CRLF. Files in JS, TS, TSX, Python, Go,
  Rust, C, C++, Java and Bash are tokenized with tree-sitter (grammars built into the binary).
- `diffeon ops --json`: the detected operations per file, with no server.
- Agent notes and a guided tour (`--notes <file.json>`, `diffeon note`, `diffeon focus`), with a
  changeset title and description, claims checked against the ops, and a list of the changes no
  note covers.
- The review loop: comments, a verdict and "Send to agent", returned as JSON by `diffeon wait`;
  "Copy" (the review as Markdown) and "Commit & close" once an agent waits.
- `--watch` to follow the worktree or index as it changes.
- `diffeon skill`: installs the `diffeon-review` agent skill for the coding agents on the machine.
- Colour themes (including Tokyo Night and One Dark) and `prefers-reduced-motion` support.
- A single self-contained binary (`bun run build`, `bun run install-bin`).
