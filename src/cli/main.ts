#!/usr/bin/env bun
import { FORMAT_VERSION } from "../types/version.ts";
import { opsCommand } from "./commands/ops.ts";
import { reviewCommand } from "./commands/review.ts";
import { waitCommand } from "./commands/wait.ts";
import { ExitCode } from "./exit-codes.ts";
import { fail, log, printJson } from "./io.ts";

export const VERSION = "0.0.0";

const HELP = `diffeon: review a changeset as an animated morph

usage:
  diffeon [<rev-range> | --staged | --worktree] [--no-open] [--port <n>]
                                                  open the review UI; prints {url, session}
  diffeon ops [<rev-range> ...] [--json]          print detected operations per file
  diffeon wait [--session <id>] [--json]          block until the review is sent; print it
                                                  exit 4: session closed unsent, 5: no such session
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
    case "focus":
      fail("not_implemented", `'${cmd}' is not implemented yet`, argv.includes("--json"));
      return ExitCode.Usage;
    default:
      // Anything else (nothing, a revision, a flag) is the review UI.
      return reviewCommand(argv, cwd);
  }
}

if (import.meta.main) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      log(`internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      process.exit(ExitCode.Error);
    },
  );
}
