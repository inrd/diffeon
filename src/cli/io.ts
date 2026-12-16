import { FORMAT_VERSION } from "../types/version.ts";

/** stdout is for JSON results only. */
export function printJson(value: unknown): void {
  const text = JSON.stringify(value) + "\n";
  // In order, and awaited by `flushStdout` before exit. A reader that went away (EPIPE) is ignored.
  pending = pending.then(() => Bun.write(Bun.stdout, text)).then(
    () => {},
    () => {},
  );
}

let pending: Promise<void> = Promise.resolve();

/**
 * Resolves once everything `printJson` wrote has been handed to the OS. `process.exit` drops
 * unwritten output when stdout is a pipe (an agent reading `ops --json` got the first 64 KB).
 */
export function flushStdout(): Promise<void> {
  return pending;
}

/** Everything human-facing goes to stderr. */
export function log(message: string): void {
  process.stderr.write(`diffeon: ${message}\n`);
}

export type ErrorCode = "usage" | "git" | "server" | "internal" | "not_implemented" | "session_not_found" | "session_closed" | "wait_timeout" | "invalid_notes" | "invalid_note" | "invalid_focus" | "skill_conflict";

/** Report an error: always on stderr; also as JSON on stdout when the caller asked for JSON. */
export function fail(code: ErrorCode, message: string, json: boolean): void {
  log(message);
  if (json) printJson({ version: FORMAT_VERSION, error: { code, message } });
}
