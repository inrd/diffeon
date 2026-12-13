import { opAt, type Carry } from "../engine/anchors.ts";
import { checkClaim, parseClaim } from "./claims.ts";
import type { Side } from "../types/comments.ts";
import { NOTE_ID, NOTE_LIMITS, type Claim, type FocusRequest, type Note, type TourStep } from "../types/notes.ts";
import type { FileOps, LineRange, Op } from "../types/ops.ts";
import { FORMAT_VERSION } from "../types/version.ts";

/**
 * Checks the agent's notes, tour and focus requests against the changeset. Each parser returns the
 * resolved value or a reason it was refused, in words an agent can act on. Nothing that points
 * outside the changeset gets through: the UI can trust every anchor.
 */

export interface NotesState {
  notes: Note[];
  tour: TourStep[];
  /** The changeset's title and description (NotesDocument). */
  title?: string;
  description?: string;
}

/** Parses a `--notes` sidecar (already JSON-decoded). */
export function parseNotesDocument(raw: unknown, files: readonly FileOps[]): NotesState | string {
  if (!isObject(raw)) return "the notes document must be a JSON object";
  if (raw.version !== FORMAT_VERSION) return `the notes document must have "version": ${FORMAT_VERSION}`;
  const { notes = [], tour = [] } = raw;
  if (!Array.isArray(notes)) return "notes must be an array";
  if (notes.length > NOTE_LIMITS.notes) return `too many notes (at most ${NOTE_LIMITS.notes})`;
  if (!Array.isArray(tour)) return "tour must be an array";
  if (tour.length > NOTE_LIMITS.tour) return `the tour is too long (at most ${NOTE_LIMITS.tour} stops)`;
  const { title, description } = raw;
  if (title !== undefined && (typeof title !== "string" || title.length > NOTE_LIMITS.short)) return `title must be a string of at most ${NOTE_LIMITS.short} characters`;
  if (description !== undefined && (typeof description !== "string" || description.length > NOTE_LIMITS.body)) return "description must be a string, and not too long";
  const about = {
    ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}),
    ...(typeof description === "string" && description.trim() ? { description: description.trim() } : {}),
  };

  // Explicit ids first, so generated ones never take an id a later note asks for.
  const taken = new Set<string>();
  for (const [i, n] of notes.entries()) {
    if (!isObject(n) || n.id === undefined) continue;
    if (typeof n.id !== "string" || !NOTE_ID.test(n.id)) return `notes[${i}].id must match ${NOTE_ID.source}`;
    if (taken.has(n.id)) return `notes[${i}].id '${n.id}' is used twice`;
    taken.add(n.id);
  }
  const out: Note[] = [];
  for (const [i, n] of notes.entries()) {
    const note = parseNote(n, files, `notes[${i}]`, taken, "sidecar", i + 1);
    if (typeof note === "string") return note;
    out.push(note);
  }

  const ids = new Set(out.map((n) => n.id));
  const steps: TourStep[] = [];
  for (const [i, t] of tour.entries()) {
    const at = `tour[${i}]`;
    if (typeof t === "string") {
      if (!ids.has(t)) return `${at} '${t}' is not the id of a note`;
      steps.push({ kind: "note", note: t });
      continue;
    }
    if (!isObject(t) || typeof t.file !== "string" || typeof t.op !== "string") return `${at} must be a note id or {"file", "op"}`;
    const f = fileOf(files, t.file);
    if (!f) return `${at}.file '${t.file}' is not a file of this changeset`;
    const op = f.ops.find((o) => o.id === t.op);
    if (!op) return `${at}.op '${t.op}' is not an op of ${f.path}`;
    const where = opLines(op, "after");
    if (!where) return `${at}.op '${t.op}' has no lines`;
    steps.push({ kind: "op", file: f.path, op: op.id, ...where });
  }
  return { ...about, notes: out, tour: steps };
}

/**
 * Parses one note (a sidecar entry, or the body of `POST /api/note`). `taken` holds the ids in use;
 * the note's id is added to it. An explicit id must not be in `taken` already, except in the
 * sidecar, where they were reserved up front. A missing id becomes `note-<position>` (1-based place
 * of the note in the session), or the next free number after it.
 */
export function parseNote(raw: unknown, files: readonly FileOps[], at: string, taken: Set<string>, origin: Note["origin"], position: number): Note | string {
  if (!isObject(raw)) return `${at} must be an object`;
  const f = typeof raw.file === "string" ? fileOf(files, raw.file) : undefined;
  if (!f) return typeof raw.file === "string" ? `${at}.file '${raw.file}' is not a file of this changeset` : `${at}.file must be a string`;
  if (raw.side !== undefined && raw.side !== "before" && raw.side !== "after") return `${at}.side must be before or after`;
  let side: Side = raw.side ?? "after";
  if (typeof raw.body !== "string" || raw.body.trim() === "") return `${at}.body must be a non-empty string`;
  if (raw.body.length > NOTE_LIMITS.body) return `${at}.body is too long`;
  for (const k of ["title", "author"] as const) {
    const v = raw[k];
    if (v !== undefined && (typeof v !== "string" || v.length > NOTE_LIMITS.short)) return `${at}.${k} must be a string of at most ${NOTE_LIMITS.short} characters`;
  }

  let op: Op | undefined;
  if (raw.op !== undefined) {
    op = typeof raw.op === "string" ? f.ops.find((o) => o.id === raw.op) : undefined;
    if (!op) return `${at}.op is not an op of ${f.path}`;
  }
  let lines: LineRange;
  if (raw.lines !== undefined) {
    const count = f[side].lines;
    const l = raw.lines;
    if (!isObject(l) || !isLine(l.start) || !isLine(l.end) || l.start > l.end || l.end > count)
      return `${at}.lines must be a range inside the ${side} side of ${f.path} (1..${count})`;
    lines = { start: l.start, end: l.end };
  } else if (op) {
    const where = opLines(op, raw.side === undefined ? "after" : side, raw.side === undefined);
    if (!where) return `${at}.op ${op.id} has no lines on the ${side} side; give lines`;
    ({ side, lines } = where);
  } else {
    return `${at} needs lines or op`;
  }

  let claim: Claim | undefined;
  if (raw.claim !== undefined) {
    const c = parseClaim(raw.claim, `${at}.claim`);
    if (typeof c === "string") return c;
    claim = c;
  }

  let id: string;
  if (raw.id !== undefined) {
    if (typeof raw.id !== "string" || !NOTE_ID.test(raw.id)) return `${at}.id must match ${NOTE_ID.source}`;
    if (origin === "live" && taken.has(raw.id)) return `${at}.id '${raw.id}' is already used`;
    id = raw.id;
  } else {
    let n = position;
    while (taken.has(`note-${n}`)) n++;
    id = `note-${n}`;
  }
  taken.add(id);

  return {
    id,
    file: f.path,
    side,
    lines,
    ...(op ? { op: op.id } : {}),
    ...(typeof raw.title === "string" && raw.title.trim() ? { title: raw.title } : {}),
    body: raw.body,
    ...(typeof raw.author === "string" && raw.author.trim() ? { author: raw.author } : {}),
    origin,
    ...(claim ? { claim, check: checkClaim(claim, f, side, lines) } : {}),
  };
}

/**
 * Carries notes and the tour to a new version of the changeset (watch mode). Each note keeps its
 * file and side, and its lines follow their text (engine/anchors.ts). Its `op` is resolved again
 * from the new lines, since op ids are positional; it is dropped when no single changed op covers
 * them, and its claim is checked again. A note whose lines are gone is kept, marked `outdated`, at its last place and without op;
 * it stays outdated. Tour op stops are carried the same way and dropped when their lines are gone
 * or no longer changed; tour note stops stay (the UI skips outdated notes).
 */
export function carryNotes(state: NotesState, carry: Carry, files: readonly FileOps[]): NotesState {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const notes = state.notes.map((n): Note => {
    if (n.outdated) return n;
    const lines = carry(n.file, n.side, n.lines);
    const { op: _op, check: _check, ...rest } = n;
    if (!lines) return { ...rest, outdated: true };
    const f = byPath.get(n.file);
    const op = n.op !== undefined && f ? opAt(f, n.side, lines) : undefined;
    // The claim is checked again: the code under it may have changed.
    const check = n.claim && f ? checkClaim(n.claim, f, n.side, lines) : undefined;
    return { ...rest, lines, ...(op ? { op } : {}), ...(check ? { check } : {}) };
  });
  const tour: TourStep[] = [];
  for (const s of state.tour) {
    if (s.kind === "note") {
      tour.push(s);
      continue;
    }
    const lines = carry(s.file, s.side, s.lines);
    const f = byPath.get(s.file);
    const op = lines && f ? opAt(f, s.side, lines) : undefined;
    if (lines && op) tour.push({ ...s, op, lines });
  }
  return { ...state, notes, tour };
}

export type ResolvedFocus = Required<Pick<FocusRequest, "file" | "side">> & Pick<FocusRequest, "line">;

/** Parses the body of `POST /api/focus`. */
export function parseFocus(raw: unknown, files: readonly FileOps[]): ResolvedFocus | string {
  if (!isObject(raw)) return "focus must be an object";
  const f = typeof raw.file === "string" ? fileOf(files, raw.file) : undefined;
  if (!f) return typeof raw.file === "string" ? `'${raw.file}' is not a file of this changeset` : "file must be a string";
  if (raw.side !== undefined && raw.side !== "before" && raw.side !== "after") return "side must be before or after";
  const side: Side = raw.side ?? "after";
  if (raw.line === undefined) return { file: f.path, side };
  const count = f[side].lines;
  if (!isLine(raw.line) || raw.line > count) return `line must be inside the ${side} side of ${f.path} (1..${count})`;
  return { file: f.path, side, line: raw.line };
}

/** A path of the changeset, or the old path of a renamed file. */
function fileOf(files: readonly FileOps[], path: string): FileOps | undefined {
  return files.find((f) => f.path === path) ?? files.find((f) => f.oldPath === path);
}

/**
 * The lines an op covers on `side`. With `fallback`, an op with nothing on that side (a delete,
 * asked for `after`) gives its other side. A rename gives the line of its first site.
 */
export function opLines(op: Op, side: Side, fallback = true): { side: Side; lines: LineRange } | null {
  const sides: Side[] = fallback ? [side, side === "after" ? "before" : "after"] : [side];
  for (const s of sides) {
    if (op.kind === "rename") {
      const site = op.sites[0];
      if (site) return { side: s, lines: { start: site[s].line, end: site[s].line } };
      continue;
    }
    const r = op[s];
    if (r) return { side: s, lines: { start: r.start, end: r.end } };
  }
  return null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isLine = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;
