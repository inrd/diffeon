import type { FileOps } from "./ops.ts";
import type { ReviewDraft } from "./comments.ts";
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
export type ServerMessage = ChangesetMessage | SentMessage | RejectedMessage | WaitingMessage;

export interface ChangesetMessage {
  version: FormatVersion;
  type: "changeset";
  session: string;
  source: { before: string; after: string };
  files: ReviewFile[];
}

/** The review was accepted; it goes to the waiting agent, or to the next `diffeon wait`. */
export interface SentMessage {
  version: FormatVersion;
  type: "sent";
  sentAt: string;
  /** True when an agent was already waiting and has received it. */
  delivered: boolean;
}

/** The review was refused (malformed); nothing was sent. */
export interface RejectedMessage {
  version: FormatVersion;
  type: "rejected";
  reason: string;
}

/** How many `diffeon wait` calls are blocked on this session right now. */
export interface WaitingMessage {
  version: FormatVersion;
  type: "waiting";
  agents: number;
}

/** Browser → server messages on the session WebSocket. */
export interface SendReviewMessage {
  version: FormatVersion;
  type: "review";
  review: ReviewDraft;
}

/** What `POST /api/wait` answers when the session ends before a review is sent (HTTP 410). */
export interface ClosedUnsent {
  version: FormatVersion;
  closed: true;
}
