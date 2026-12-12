import type { FileOps } from "./ops.ts";
import type { FormatVersion } from "./version.ts";

/**
 * A review session: one running `diffeon` UI. Its id is 16 lowercase hex characters. `wait`,
 * `note` and `focus` find the session by this id; it also acts as the access token for the
 * session's WebSocket, so treat it like a password on shared machines.
 */
export const SESSION_ID = /^[0-9a-f]{16}$/;

/** What `diffeon` prints on stdout once the UI is up. */
export interface LaunchResult {
  version: FormatVersion;
  url: string;
  session: string;
}

/** On-disk record of a running session (`<state dir>/sessions/<id>.json`). */
export interface SessionRecord {
  version: FormatVersion;
  session: string;
  url: string;
  port: number;
  pid: number;
  /** Repository root the changeset was read from. */
  root: string;
  source: { before: string; after: string };
  /** ISO 8601. */
  startedAt: string;
}

/** One file of the changeset as the browser gets it: ops plus both texts (ops carry no text). */
export interface ReviewFile {
  ops: FileOps;
  before: string;
  after: string;
}

/** Server → browser messages on the session WebSocket. */
export type ServerMessage = {
  version: FormatVersion;
  type: "changeset";
  session: string;
  source: { before: string; after: string };
  files: ReviewFile[];
};
