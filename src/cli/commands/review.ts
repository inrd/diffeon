import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GitError, readChangeset } from "../../git/changeset.ts";
import { parseNotesDocument, type NotesState } from "../../server/notes.ts";
import { startServer, type ReviewServer } from "../../server/server.ts";
import { clearPendingReview, newSessionId, pruneStaleReviews, removeSession, savePendingReview, writeSession } from "../../server/sessions.ts";
import type { ReviewDocument } from "../../types/comments.ts";
import type { ChangesetMessage, LaunchResult } from "../../types/session.ts";
import { FORMAT_VERSION } from "../../types/version.ts";
import { parseArgs, UsageError, type ParsedArgs } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";
import { opsOf, specFromArgs } from "./ops.ts";

export const REVIEW_HELP = `usage: diffeon [<rev> | <rev>..<rev> | <rev>...<rev> | <rev> <rev> | --staged | --worktree] [--no-open] [--port <n>] [--notes <file.json>] [-- <path>...]`;

export interface ReviewOptions {
  /** Resolves when the session should end. Defaults to SIGINT / SIGTERM. */
  until?: Promise<unknown>;
}

/**
 * The default command: read the changeset, serve the review UI, open the browser, print
 * `{version, url, session}` on stdout, and run until interrupted. Output is always JSON.
 */
export async function reviewCommand(argv: string[], cwd: string, opts: ReviewOptions = {}): Promise<number> {
  let args: ParsedArgs;
  let port = 0;
  try {
    args = parseArgs(argv, { flags: ["json", "staged", "worktree", "no-open"], options: ["port", "notes"] });
    const p = args.options.get("port");
    if (p !== undefined) {
      port = Number(p);
      if (!/^\d+$/.test(p) || port > 65535) throw new UsageError(`--port must be an integer in 0..65535, got '${p}'`);
    }
  } catch (e) {
    if (e instanceof UsageError) {
      fail("usage", `${e.message}\n${REVIEW_HELP}`, true);
      return ExitCode.Usage;
    }
    throw e;
  }

  let message: ChangesetMessage;
  const session = newSessionId();
  let root: string;
  try {
    const cs = readChangeset(cwd, specFromArgs(args.positionals, args.flags), args.rest);
    const doc = opsOf(cs);
    root = cs.root;
    message = {
      version: FORMAT_VERSION,
      type: "changeset",
      session,
      source: doc.source,
      files: doc.files.map((ops, i) => ({ ops, before: cs.files[i]!.before, after: cs.files[i]!.after })),
    };
  } catch (e) {
    if (e instanceof UsageError) {
      fail("usage", `${e.message}\n${REVIEW_HELP}`, true);
      return ExitCode.Usage;
    }
    if (e instanceof GitError) {
      fail("git", e.message, true);
      return ExitCode.Git;
    }
    throw e;
  }

  let notes: NotesState | undefined;
  const notesFile = args.options.get("notes");
  if (notesFile !== undefined) {
    const loaded = loadNotes(resolve(cwd, notesFile), message);
    if (typeof loaded === "string") {
      fail("invalid_notes", `${notesFile}: ${loaded}`, true);
      return ExitCode.Usage;
    }
    notes = loaded;
  }

  pruneStaleReviews();
  let server: ReviewServer;
  try {
    // A review sent while no agent waits is kept on disk too, so `wait` gets it even after this
    // process exits. If that fails it still lives in memory for a `wait` on the running session.
    const onPending = (doc: ReviewDocument | null) => {
      try {
        if (doc) savePendingReview(root, doc);
        else clearPendingReview(session);
      } catch (e) {
        log(`could not ${doc ? "save" : "remove"} the pending review: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    server = startServer({ session, message, port, onPending, ...(notes ? { notes } : {}) });
  } catch (e) {
    fail("server", `could not start the server: ${e instanceof Error ? e.message : String(e)}`, true);
    return ExitCode.Server;
  }

  writeSession({
    version: FORMAT_VERSION,
    session,
    url: server.url,
    port: server.port,
    pid: process.pid,
    root,
    source: message.source,
    startedAt: new Date().toISOString(),
  });
  const result: LaunchResult = { version: FORMAT_VERSION, url: server.url, session };
  printJson(result);
  if (notes) log(`loaded ${notes.notes.length} note(s) and a ${notes.tour.length}-stop tour`);
  log(`reviewing ${message.files.length} file(s), ${message.source.before} → ${message.source.after}, at ${server.url}`);
  if (!args.flags.has("no-open")) openBrowser(server.url);

  await (opts.until ?? interrupted());
  await server.stop();
  removeSession(session);
  log("session closed");
  return ExitCode.Ok;
}

/** Reads and checks a `--notes` sidecar against the changeset. */
function loadNotes(path: string, message: ChangesetMessage): NotesState | string {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    return e instanceof SyntaxError ? `not valid JSON (${e.message})` : "cannot be read";
  }
  return parseNotesDocument(raw, message.files.map((f) => f.ops));
}

function interrupted(): Promise<void> {
  return new Promise((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  try {
    const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    p.exited.then((code) => {
      if (code !== 0) log(`could not open a browser (${cmd[0]} exited with ${code}); open ${url}`);
    });
  } catch {
    log(`could not open a browser; open ${url}`);
  }
}
