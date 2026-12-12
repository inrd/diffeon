import type { FocusRequest, FocusResult } from "../../types/notes.ts";
import { SESSION_ID } from "../../types/session.ts";
import { parseArgs, UsageError } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";
import { changesetPath } from "../session.ts";
import { liveSession, post } from "./live.ts";

export const FOCUS_HELP = `usage: diffeon focus [--session <id>] <path>[:<line>] [--side before|after] [--json]`;

/**
 * `diffeon focus`: make the open UI jump to a file, and a line of it. Prints
 * `{version, session, file, side, line?, browsers}`; `browsers: 0` means no tab is open yet (the
 * next one to open jumps there). Output is always JSON.
 */
export async function focusCommand(argv: string[], cwd: string): Promise<number> {
  let req: FocusRequest;
  let session: string | undefined;
  try {
    const args = parseArgs(argv, { flags: ["json"], options: ["session", "side"] });
    session = args.options.get("session");
    if (session !== undefined && !SESSION_ID.test(session)) throw new UsageError(`--session must be 16 hex characters, got '${session}'`);
    const [target, ...extra] = [...args.positionals, ...args.rest];
    if (!target) throw new UsageError("a <path>[:<line>] is required");
    if (extra.length) throw new UsageError(`unexpected argument '${extra[0]}'`);
    // The line is a trailing `:<digits>`; anything else is part of the path.
    const m = /^(.*):(\d+)$/.exec(target);
    req = { file: m ? m[1]! : target };
    if (m) {
      const line = Number(m[2]);
      if (line < 1) throw new UsageError(`line must be 1 or more, got ${line}`);
      req.line = line;
    }
    if (!req.file) throw new UsageError("the path is empty");
    const side = args.options.get("side");
    if (side !== undefined) {
      if (side !== "before" && side !== "after") throw new UsageError(`--side must be before or after, got '${side}'`);
      req.side = side;
    }
  } catch (e) {
    if (e instanceof UsageError) {
      fail("usage", `${e.message}\n${FOCUS_HELP}`, true);
      return ExitCode.Usage;
    }
    throw e;
  }

  const r = liveSession(session, cwd);
  if (typeof r === "number") return r;
  req.file = changesetPath(req.file, cwd, r.root);
  const res = await post<FocusResult>(r, "focus", req, "invalid_focus");
  if (typeof res === "number") return res;
  printJson(res);
  log(`focused ${res.file}${res.line ? `:${res.line}` : ""} in ${res.browsers} tab(s)`);
  return ExitCode.Ok;
}
