#!/usr/bin/env bun
import { FORMAT_VERSION } from "../types/version.ts";
import { focusCommand } from "./commands/focus.ts";
import { noteCommand } from "./commands/note.ts";
import { opsCommand } from "./commands/ops.ts";
import { reviewCommand } from "./commands/review.ts";
import { skillCommand } from "./commands/skill.ts";
import { waitCommand } from "./commands/wait.ts";
import { ExitCode } from "./exit-codes.ts";
import { flushStdout, log, printJson } from "./io.ts";
import { VERSION } from "./version.ts";

const HELP = `diffeon: review a changeset as an animated morph

usage:
  diffeon [<rev-range> | --staged | --worktree] [--watch] [--no-open] [--port <n>] [--notes <file.json>]
                                                  open the review UI; prints {url, session}
                                                  --watch: update it as the worktree / index change
  diffeon ops [<rev-range> ...] [--json]          print detected operations per file
  diffeon wait [--session <id>] [--timeout <d>] [--json]
                                                  block until the review is sent; print it
                                                  --timeout: give up after <d> (90s, 30m, 2h)
                                                  exit 4: session closed unsent, 5: no such session,
                                                  7: timed out (the session keeps running)
  diffeon note [--session <id>] --file <path> (--line <n>[-<m>] | --op <id>) --text <md | ->
               [--side before|after] [--title <t>] [--author <a>] [--id <note-id>]
                                                  add a note to the running session
  diffeon focus [--session <id>] <path>[:<line>] [--side before|after]
                                                  make the UI jump there
  diffeon skill (show | install | status | uninstall) [--agent <a>]...
                                                  the diffeon-review agent skill (how to present a
                                                  change and write a good tour) for coding agents
  diffeon --version

Results are JSON on stdout; logs go to stderr.`;

export async function run(argv: string[], cwd = process.cwd()): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === "--version") {
    printJson({ version: FORMAT_VERSION, diffeon: VERSION });
    return ExitCode.Ok;
  }
  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    process.stderr.write(HELP + "\n");
    return ExitCode.Ok;
  }
  switch (cmd) {
    case "ops":
      return opsCommand(rest, cwd);
    case "wait":
      return waitCommand(rest, cwd);
    case "note":
      return noteCommand(rest, cwd);
    case "focus":
      return focusCommand(rest, cwd);
    case "skill":
      return skillCommand(rest);
    default:
      // Anything else (nothing, a revision, a flag) is the review UI.
      return reviewCommand(argv, cwd);
  }
}

if (import.meta.main) {
  run(process.argv.slice(2)).then(
    async (code) => {
      await flushStdout();
      process.exit(code);
    },
    async (e: unknown) => {
      log(`internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      await flushStdout();
      process.exit(ExitCode.Error);
    },
  );
}
