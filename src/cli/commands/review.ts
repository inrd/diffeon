import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GitError, readChangeset, type ChangeSpec, type Changeset } from "../../git/changeset.ts";
import { watchRepo, type RepoWatcher } from "../../git/watch.ts";
import { claimWarning } from "../../server/claims.ts";
import { parseNotesDocument, type NotesState } from "../../server/notes.ts";
import { startServer, type ReviewServer } from "../../server/server.ts";
import { clearPendingReview, newSessionId, pruneStaleReviews, removeSession, savePendingReview, writeSession } from "../../server/sessions.ts";
import type { ReviewDocument } from "../../types/comments.ts";
import type { ChangesetMessage, LaunchResult, ReviewFile } from "../../types/session.ts";
import { encodeTokens } from "../../engine/index.ts";
import type { Syntax } from "../../syntax/index.ts";
import { FORMAT_VERSION } from "../../types/version.ts";
import { parseArgs, UsageError, type ParsedArgs } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";
import { analyze, specFromArgs, syntaxFor } from "./ops.ts";

export const REVIEW_HELP = `usage: diffeon [<rev> | <rev>..<rev> | <rev>...<rev> | <rev> <rev> | --staged | --worktree] [--watch] [--no-open] [--port <n>] [--notes <file.json>] [-- <path>...]`;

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
    args = parseArgs(argv, { flags: ["json", "staged", "worktree", "no-open", "watch"], options: ["port", "notes"] });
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
  const watching = args.flags.has("watch");
  let root: string;
  let spec: ChangeSpec;
  let lastKey: string;
  let syntax: Syntax | null = null;
  try {
    spec = specFromArgs(args.positionals, args.flags);
    if (watching && spec.kind === "revs" && spec.after !== null)
      throw new UsageError("--watch needs the after side to be the working tree or the index; a range of two revisions never changes");
    const cs = readChangeset(cwd, spec, args.rest);
    root = cs.root;
    lastKey = changesetKey(cs);
    syntax = await syntaxFor(cs);
    message = changesetMessage(session, cs, watching, syntax);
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

  let watcher: RepoWatcher | null = null;
  let ended = false;
  if (watching) {
    let retries = 0;
    let running: Promise<void> = Promise.resolve();
    // One at a time: loading a new grammar is async, and updates must stay in order.
    const recompute = () => {
      running = running.then(update).catch((e: unknown) => log(`watch: update failed (${e instanceof Error ? e.message : String(e)})`));
    };
    const update = async () => {
      if (ended) return;
      let cs: Changeset;
      try {
        cs = readChangeset(root, spec, args.rest);
      } catch (e) {
        // Usually a race (a file deleted while it was read, git busy mid-commit): try again shortly.
        log(`watch: could not read the changeset (${e instanceof Error ? e.message : String(e)})`);
        if (retries++ < 3) setTimeout(recompute, 500);
        return;
      }
      retries = 0;
      const key = changesetKey(cs);
      if (key === lastKey) return;
      lastKey = key;
      syntax = await syntaxFor(cs, syntax);
      if (ended) return;
      const next = changesetMessage(session, cs, true, syntax);
      server.update(next);
      log(`watch: updated, ${next.files.length} file(s)`);
    };
    try {
      watcher = watchRepo({ root, staged: spec.kind === "staged", onChange: recompute, log });
      log(`watching ${root} for changes`);
    } catch (e) {
      await server.stop();
      fail("server", `could not watch the repository: ${e instanceof Error ? e.message : String(e)}`, true);
      return ExitCode.Server;
    }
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
  if (notes) {
    log(`loaded ${notes.notes.length} note(s) and a ${notes.tour.length}-stop tour`);
    for (const n of notes.notes) {
      const w = claimWarning(n);
      if (w) log(w);
    }
  }
  log(`reviewing ${message.files.length} file(s), ${message.source.before} → ${message.source.after}, at ${server.url}`);
  if (!args.flags.has("no-open")) openBrowser(server.url);

  await (opts.until ?? interrupted());
  ended = true;
  watcher?.close();
  await server.stop();
  removeSession(session);
  log("session closed");
  return ExitCode.Ok;
}

function changesetMessage(session: string, cs: Changeset, watching: boolean, syntax: Syntax | null): ChangesetMessage {
  const { doc, tokens } = analyze(cs, syntax);
  return {
    version: FORMAT_VERSION,
    type: "changeset",
    session,
    source: doc.source,
    files: doc.files.map((ops, i) => {
      const f: ReviewFile = { ops, before: cs.files[i]!.before, after: cs.files[i]!.after };
      const t = tokens[i];
      if (t) f.tokens = { before: encodeTokens(t.before.lines), after: encodeTokens(t.after.lines) };
      return f;
    }),
    ...(watching ? { watching: true } : {}),
  };
}

/** Identifies a changeset's content, so watch mode only pushes real changes. */
function changesetKey(cs: Changeset): string {
  const h = new Bun.CryptoHasher("sha256");
  h.update(JSON.stringify(cs.source));
  for (const f of cs.files) h.update(JSON.stringify([f.path, f.oldPath ?? null, f.status, f.before, f.after]));
  return h.digest("hex");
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
