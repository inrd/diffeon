import type { FormatVersion } from "./version.ts";

/**
 * Ops format, version 1. This is the contract `diffeon ops --json` prints and the browser consumes.
 * Changes after milestone 1 must be additive; anything breaking bumps FORMAT_VERSION.
 *
 * Conventions:
 * - Lines are 1-based. Columns are 1-based character offsets into the raw line (tabs count as 1).
 * - A LineRange is inclusive on both ends: { start: 3, end: 5 } is lines 3, 4 and 5.
 * - Op ids are `op-<n>`, unique within a file, numbered in reading order of the after side.
 */

export type OpKind = "same" | "shift" | "move" | "edit" | "rename" | "delete" | "insert";

export interface LineRange {
  start: number;
  end: number;
}

/** Lines on the before side mapped to lines on the after side. 1:1, or 1:n / n:1 for a split or merge. */
export interface LinePair {
  before: LineRange;
  after: LineRange;
}

export interface TokenRef {
  line: number;
  col: number;
  text: string;
}

/**
 * Token-level change inside an edited line pair. Whitespace is not a token.
 * - keep: the token is in both lines (it may slide horizontally).
 * - delete / insert: the token only exists on one side.
 * - swap: one word replaced by another of the same kind: an identifier, or (with syntax tokens) a
 *   word inside a comment or string. `rename` links it to the rename op when the same swap happens
 *   at two or more sites in the file.
 */
export type TokenOp =
  | { kind: "keep"; before: TokenRef; after: TokenRef }
  | { kind: "delete"; before: TokenRef }
  | { kind: "insert"; after: TokenRef }
  | { kind: "swap"; before: TokenRef; after: TokenRef; rename?: string };

export interface EditPair extends LinePair {
  /** Set when one line became several (split) or several became one (merge). */
  shape?: "split" | "merge";
  tokens: TokenOp[];
}

interface OpBase {
  id: string;
  /** Id of the enclosing move op, for edits, deletes and inserts inside a moved block. */
  parent?: string;
}

/** Identical lines that stayed in order (their line numbers may differ). before/after have equal length. */
export interface SameOp extends OpBase {
  kind: "same";
  before: LineRange;
  after: LineRange;
}

/** Stayed in order with the same tokens, but whitespace changed: re-indentation, spacing, line breaks. */
export interface ShiftOp extends OpBase {
  kind: "shift";
  before: LineRange;
  after: LineRange;
  pairs: LinePair[];
}

/**
 * A block that left the in-order spine and travels to a new place. `pairs` lists its lines whose
 * tokens are unchanged; anything else inside it is a child op (edit / delete / insert) whose id is
 * in `children`. `pure` is true when there are no children: a move and nothing else.
 */
export interface MoveOp extends OpBase {
  kind: "move";
  before: LineRange;
  after: LineRange;
  pure: boolean;
  /** True when some moved lines were also re-indented or re-spaced (does not make it impure). */
  whitespaceChanged: boolean;
  pairs: LinePair[];
  children: string[];
}

export interface EditOp extends OpBase {
  kind: "edit";
  before: LineRange;
  after: LineRange;
  pairs: EditPair[];
  /** True when every changed token is a swap that belongs to a rename op. */
  renameOnly: boolean;
}

export interface DeleteOp extends OpBase {
  kind: "delete";
  before: LineRange;
  after: null;
  /** True when every deleted line is blank or a lone bracket. */
  trivial: boolean;
}

export interface InsertOp extends OpBase {
  kind: "insert";
  before: null;
  after: LineRange;
  trivial: boolean;
}

export interface RenameSite {
  before: { line: number; col: number };
  after: { line: number; col: number };
  /** The edit op that contains this site. */
  op: string;
}

/** The same word swap seen at two or more sites. Groups the swaps; carries no line ranges. */
export interface RenameOp extends OpBase {
  kind: "rename";
  before: null;
  after: null;
  from: string;
  to: string;
  sites: RenameSite[];
}

export type Op = SameOp | ShiftOp | MoveOp | EditOp | DeleteOp | InsertOp | RenameOp;

export type Eol = "lf" | "crlf" | "mixed" | "none";

export interface TextInfo {
  lines: number;
  eol: Eol;
  finalNewline: boolean;
}

export interface OpsSummary {
  /** Number of ops of each kind, children included. */
  ops: Record<OpKind, number>;
  /** Non-blank lines that really disappear or appear (deletes and inserts, children included). */
  changedLines: { deleted: number; inserted: number };
  /** What a classic exact line diff shows, as `git diff --numstat` would count it. */
  classic: { deleted: number; added: number };
}

/** Engine output for one file. */
export interface DiffResult {
  /** The line tokenizer's language family (`javascript` also covers TypeScript). */
  language: string;
  /**
   * The tree-sitter grammar the tokens came from (e.g. `typescript`, `tsx`, `python`), when the
   * file was parsed. Absent when the line tokenizer was used. Added in milestone 6.
   */
  syntax?: string;
  before: TextInfo;
  after: TextInfo;
  ops: Op[];
  summary: OpsSummary;
}

export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "binary";

export interface FileOps extends DiffResult {
  path: string;
  /** Previous path when git detected a file rename. */
  oldPath?: string;
  status: FileStatus;
}

export interface OpsDocument {
  version: FormatVersion;
  /** What was compared, e.g. { before: "HEAD", after: "worktree" }. */
  source: { before: string; after: string };
  files: FileOps[];
}

export const OP_KINDS: readonly OpKind[] = ["same", "shift", "move", "edit", "rename", "delete", "insert"];
