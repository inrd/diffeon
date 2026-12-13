import type { Side } from "../../types/comments.ts";
import { claimWarning } from "../../server/claims.ts";
import { CLAIM_KINDS, type Claim, type NoteInput, type NoteResult } from "../../types/notes.ts";
import { SESSION_ID } from "../../types/session.ts";
import { parseArgs, UsageError } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";
import { changesetPath } from "../session.ts";
import { liveSession, post } from "./live.ts";

export const NOTE_HELP = `usage: diffeon note [--session <id>] --file <path> (--line <n>[-<m>] | --op <op-id>) --text <markdown | ->
                   [--side before|after] [--title <t>] [--author <name>] [--id <note-id>]
                   [--claim unchanged|whitespace-only|pure-move|rename[:<from>:<to>]] [--json]`;

/**
 * `diffeon note`: add a note to a running session; the UI shows it at once. Prints the note as the
 * server resolved it (`{version, session, note}`). Output is always JSON. `--text -` reads the body
 * from stdin.
 */
export async function noteCommand(argv: string[], cwd: string, stdin: () => Promise<string> = () => Bun.stdin.text()): Promise<number> {
  let input: NoteInput;
  let session: string | undefined;
  try {
    const args = parseArgs(argv, { flags: ["json"], options: ["session", "file", "line", "op", "side", "text", "title", "author", "id", "claim"] });
    const o = args.options;
    if (args.positionals.length || args.rest.length) throw new UsageError(`unexpected argument '${[...args.positionals, ...args.rest][0]}'`);
    session = o.get("session");
    if (session !== undefined && !SESSION_ID.test(session)) throw new UsageError(`--session must be 16 hex characters, got '${session}'`);
    const file = o.get("file");
    if (!file) throw new UsageError("--file is required");
    let text = o.get("text");
    if (text === undefined) throw new UsageError("--text is required");
    if (text === "-") text = await stdin();
    if (text.trim() === "") throw new UsageError("--text must not be empty");
    input = { file, body: text };
    const side = o.get("side");
    if (side !== undefined) {
      if (side !== "before" && side !== "after") throw new UsageError(`--side must be before or after, got '${side}'`);
      input.side = side satisfies Side;
    }
    const line = o.get("line");
    if (line !== undefined) {
      const m = /^(\d+)(?:-(\d+))?$/.exec(line);
      const start = Number(m?.[1]);
      const end = Number(m?.[2] ?? m?.[1]);
      if (!m || start < 1 || end < start) throw new UsageError(`--line must be <n> or <n>-<m> with 1 <= n <= m, got '${line}'`);
      input.lines = { start, end };
    }
    const op = o.get("op");
    if (op !== undefined) input.op = op;
    if (line === undefined && op === undefined) throw new UsageError("--line or --op is required");
    const claim = o.get("claim");
    if (claim !== undefined) input.claim = parseClaimFlag(claim);
    for (const k of ["title", "author", "id"] as const) {
      const v = o.get(k);
      if (v !== undefined) input[k] = v;
    }
  } catch (e) {
    if (e instanceof UsageError) {
      fail("usage", `${e.message}\n${NOTE_HELP}`, true);
      return ExitCode.Usage;
    }
    throw e;
  }

  const r = liveSession(session, cwd);
  if (typeof r === "number") return r;
  input.file = changesetPath(input.file, cwd, r.root);
  const res = await post<NoteResult>(r, "note", input, "invalid_note");
  if (typeof res === "number") return res;
  printJson(res);
  const w = claimWarning(res.note);
  if (w) log(w);
  log(`added ${res.note.id} on ${res.note.file} ${res.note.side} L${res.note.lines.start}${res.note.lines.end > res.note.lines.start ? `-${res.note.lines.end}` : ""}`);
  return ExitCode.Ok;
}

/** `--claim`: a claim kind, or `rename:<from>:<to>` (either name may be empty to leave it open). */
function parseClaimFlag(v: string): Claim {
  const [kind, ...names] = v.split(":");
  if (kind === "rename" && names.length === 2) {
    const [from, to] = names as [string, string];
    return { kind, ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }
  const k = CLAIM_KINDS.find((c) => c === v);
  if (!k) throw new UsageError(`--claim must be ${CLAIM_KINDS.join(", ")} or rename:<from>:<to>, got '${v}'`);
  return { kind: k } as Claim;
}
