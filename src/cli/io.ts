import { FORMAT_VERSION } from "../types/version.ts";

/** stdout is for JSON results only. */
export function printJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value) + "\n");
}

/** Everything human-facing goes to stderr. */
export function log(message: string): void {
  process.stderr.write(`diffeon: ${message}\n`);
}

export type ErrorCode = "usage" | "git" | "server" | "internal" | "not_implemented" | "session_not_found" | "session_closed" | "invalid_notes" | "invalid_note" | "invalid_focus" | "skill_conflict";

/** Report an error: always on stderr; also as JSON on stdout when the caller asked for JSON. */
export function fail(code: ErrorCode, message: string, json: boolean): void {
  log(message);
  if (json) printJson({ version: FORMAT_VERSION, error: { code, message } });
}
