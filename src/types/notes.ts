import type { Side } from "./comments.ts";
import type { LineRange } from "./ops.ts";
import type { FormatVersion } from "./version.ts";

/**
 * Notes format, version 1: the agent's annotations on the changeset, loaded at launch from a
 * sidecar (`diffeon --notes notes.json`) or added live (`diffeon note`). Changes after milestone 4
 * must be additive.
 *
 * Conventions are the ops format's: lines are 1-based and ranges are inclusive. File paths are the
 * changeset's (`path` in the ops; a renamed file's old path is accepted too and mapped to the new).
 */

/** One note as the agent writes it. Anchored to lines, to an op, or to both. */
export interface NoteInput {
  /**
   * Lets the tour refer to the note. Letters, digits, `.`, `_`, `-`; at most 64 characters; unique.
   * Assigned (`note-<n>`) when missing.
   */
  id?: string;
  file: string;
  /** Which text `lines` refers to. Default `after`. */
  side?: Side;
  /** Lines the note is about. Needed unless `op` is given. */
  lines?: LineRange;
  /** Id of an op of that file (`op-<n>`); without `lines`, the note covers that op's lines. */
  op?: string;
  title?: string;
  /** Markdown. Never empty. */
  body: string;
  /** Who wrote it, e.g. the agent's name. */
  author?: string;
  /**
   * What the agent says about the note's lines, in a form diffeon checks against the detected ops
   * (see Claim). Added with SOL-211.
   */
  claim?: Claim;
}

/**
 * A statement about a note's lines that diffeon verifies against the ops that cover them (on the
 * note's side), so the human sees when the agent misdescribes a change. Ops that only lie partly
 * inside the lines count in full.
 * - `unchanged`: only `same` ops.
 * - `whitespace-only`: only `same` and `shift` ops (re-indentation, spacing, line breaks).
 * - `pure-move`: only `same` ops and pure moves, at least one move.
 * - `rename`: only `same`, `shift` and rename-only edits, at least one rename site; with `from`
 *   and/or `to`, every rename there is that one.
 */
export type Claim = { kind: "unchanged" } | { kind: "whitespace-only" } | { kind: "pure-move" } | { kind: "rename"; from?: string; to?: string };

export const CLAIM_KINDS: readonly Claim["kind"][] = ["unchanged", "whitespace-only", "pure-move", "rename"];

/** The result of checking a claim against the ops. */
export interface ClaimCheck {
  holds: boolean;
  /** What the ops show, in words, e.g. "op-4 is an edit (L12-14)". Says why when it doesn't hold. */
  found: string;
  /** The ops covering the note's lines (top-level ids, `same` left out). */
  ops: string[];
}

/**
 * A tour stop: a note id, or an op of a file. The tour is the order the agent wants the human to
 * read the change in.
 */
export type TourItem = string | { file: string; op: string };

/** The sidecar file given to `--notes`. */
export interface NotesDocument {
  version: FormatVersion;
  /**
   * What the changeset is about, shown above the code before anything else: a short `title`
   * (plain text with inline markdown) and a `description` (markdown, a paragraph or a few). Both
   * optional. Added with SOL-210.
   */
  title?: string;
  description?: string;
  notes?: NoteInput[];
  tour?: TourItem[];
}

/** A note once the server has checked it against the changeset: every anchor resolved. */
export interface Note {
  id: string;
  file: string;
  side: Side;
  lines: LineRange;
  op?: string;
  title?: string;
  body: string;
  author?: string;
  /** Where it came from: the `--notes` sidecar or `diffeon note`. */
  origin: "sidecar" | "live";
  claim?: Claim;
  /** The claim checked against the current ops. Absent without a claim, and on an outdated note. */
  check?: ClaimCheck;
  /**
   * Set when watch mode updated the changeset and the note's lines no longer exist (see
   * ReviewComment.outdated). `file`, `side` and `lines` say where it was; `op` is absent. The UI
   * lists it apart and the tour skips it. Added in milestone 5.
   */
  outdated?: true;
}

/** A resolved tour stop. */
export type TourStep = { kind: "note"; note: string } | { kind: "op"; file: string; op: string; side: Side; lines: LineRange };

/** What `diffeon note` prints on stdout. */
export interface NoteResult {
  version: FormatVersion;
  session: string;
  note: Note;
}

/** What `diffeon focus` asks for (the body of `POST /api/focus`). */
export interface FocusRequest {
  file: string;
  /** Default `after`. */
  side?: Side;
  /** Omitted: show the file's first change. */
  line?: number;
}

/** What `diffeon focus` prints on stdout. */
export interface FocusResult {
  version: FormatVersion;
  session: string;
  file: string;
  side: Side;
  line?: number;
  /** How many open browser tabs were told to jump. 0 means nobody has the UI open yet; the next tab that opens jumps there. */
  browsers: number;
}

/** Limits the server enforces on notes. */
export const NOTE_LIMITS = {
  notes: 1000,
  tour: 1000,
  /** Characters, per body. */
  body: 64 * 1024,
  /** Characters, per title and author. */
  short: 200,
} as const;

export const NOTE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
