/** Stable process exit codes. Agents depend on these: never renumber. */
export const ExitCode = {
  Ok: 0,
  /** Unexpected internal error. */
  Error: 1,
  /** Bad arguments or flags. */
  Usage: 2,
  /** Not inside a git repository, or the revision range is invalid. */
  Git: 3,
  /** `wait`: the session closed without the human sending a review. */
  SessionClosedUnsent: 4,
  /** `wait` / `note` / `focus`: no such session. */
  SessionNotFound: 5,
  /** The review server could not start (for example, `--port` is already in use). */
  Server: 6,
  /** `wait`: `--timeout` ran out before a review was sent. The session keeps running. */
  WaitTimeout: 7,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
