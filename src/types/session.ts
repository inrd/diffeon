import type { FileOps } from "./ops.ts";
import type { ReviewDraft, Side } from "./comments.ts";
import type { Note, TourStep } from "./notes.ts";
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
  /**
   * The tokens the engine compared, when they came from a syntax tree (`ops.syntax` is set). The
   * browser must draw these, not re-tokenize lines: token ops point at them. Added in milestone 6.
   */
  tokens?: { before: WireTokens; after: WireTokens };
}

/**
 * Tokens of a text, one array per line: `[col, length, kind, col, length, kind, …]`, with col a
 * 0-based character offset and kind an index into `TOKEN_KINDS` (`src/engine/tokenize/wire.ts`).
 */
export type WireTokens = number[][];

/** Server → browser messages on the session WebSocket. */
export type ServerMessage = ChangesetMessage | SentMessage | RejectedMessage | WaitingMessage | NotesMessage | FocusMessage;

export interface ChangesetMessage {
  version: FormatVersion;
  type: "changeset";
  session: string;
  source: { before: string; after: string };
  files: ReviewFile[];
  /**
   * True when the session runs with `--watch`: the server sends a new changeset message whenever
   * the changeset changes, followed by the notes carried over to it. Added in milestone 5.
   */
  watching?: boolean;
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
  /**
   * True once any `diffeon wait` has called this session (blocked or picking up a pending review),
   * and from then on: an agent is on the other end. The UI offers "Commit & close" only then
   * (SOL-222). Added with SOL-222.
   */
  agentSeen?: boolean;
}

/** Every note and the tour. Sent after the changeset, and again whenever a note is added. */
export interface NotesMessage {
  version: FormatVersion;
  type: "notes";
  notes: Note[];
  tour: TourStep[];
  /** The changeset's title and description from the `--notes` sidecar (SOL-210). */
  title?: string;
  description?: string;
  /** Id of the note just added live, if that is why this was sent. */
  added?: string;
}

/** `diffeon focus`: show this file (and line). Also sent to a tab that opens after the request. */
export interface FocusMessage {
  version: FormatVersion;
  type: "focus";
  file: string;
  side: Side;
  line?: number;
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
