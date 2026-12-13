import type { Region } from "../timeline/index.ts";
import type { Side } from "../types/comments.ts";
import type { Note, TourStep } from "../types/notes.ts";
import type { LineRange } from "../types/ops.ts";
import { regionFor, stepAnchor, tourStops, type UncoveredRegion } from "./notes.ts";

/**
 * The one way through a review (SOL-219): what `j` / `k` and `n` / `p` both step through, under
 * one counter.
 *
 * - With an agent tour: its stops, then the regions with changes it leaves out (SOL-212), then the
 *   files with nothing to morph that no note is on (binary, renamed only), so nothing is skipped
 *   in silence.
 * - Without one (no notes, or notes but no tour): every region in file order, with files that
 *   have nothing to morph in their place.
 *
 * Pure, so tests can run it.
 */
export type Step =
  /** A stop of the agent's tour: a note, or an op without words. */
  | { kind: "tour"; step: TourStep }
  /** A region with changes the tour leaves out. */
  | { kind: "uncovered"; file: string; region: number; first: { side: Side; lines: LineRange } }
  /** A region of a file, in file order; -1 for a file with nothing to morph. */
  | { kind: "region"; file: string; region: number };

export interface SequenceFile {
  path: string;
  regions: readonly Region[];
}

export function sequence(files: readonly SequenceFile[], notes: readonly Note[], tour: readonly TourStep[], uncovered: readonly UncoveredRegion[]): Step[] {
  const order = files.map((f) => f.path);
  const stops = tour.length ? tourStops(notes, tour, order).filter((s) => stepAnchor(s, notes) !== null) : [];
  if (!stops.length) return files.flatMap((f) => (f.regions.length ? f.regions.map((_, region) => ({ kind: "region" as const, file: f.path, region })) : [{ kind: "region" as const, file: f.path, region: -1 }]));
  const noted = new Set(notes.filter((n) => !n.outdated).map((n) => n.file));
  return [
    ...stops.map((step) => ({ kind: "tour" as const, step })),
    ...uncovered.map((u) => ({ kind: "uncovered" as const, file: u.file, region: u.region, first: { side: u.ops[0]!.side, lines: u.ops[0]!.lines } })),
    ...files.filter((f) => f.regions.length === 0 && !noted.has(f.path)).map((f) => ({ kind: "region" as const, file: f.path, region: -1 })),
  ];
}

/** Where a step takes you: a file, its region (-1: none), and the lines to show and mark, if any. */
export interface Place {
  file: string;
  region: number;
  anchor?: { side: Side; lines: LineRange };
  note?: string;
}

export function placeOf(step: Step, files: readonly SequenceFile[], notes: readonly Note[]): Place | null {
  if (step.kind === "region") return { file: step.file, region: step.region };
  if (step.kind === "uncovered") return { file: step.file, region: step.region, anchor: step.first };
  const a = stepAnchor(step.step, notes);
  if (!a) return null;
  const f = files.find((x) => x.path === a.file);
  const place: Place = { file: a.file, region: f ? regionFor(f.regions, a.side, a.lines) : -1, anchor: { side: a.side, lines: a.lines } };
  if (a.note) place.note = a.note.id;
  return place;
}

/** The first step that shows region `region` of `file`, or -1: browsing there puts the counter on it. */
export function stepAt(steps: readonly Step[], files: readonly SequenceFile[], notes: readonly Note[], file: string, region: number): number {
  return steps.findIndex((s) => {
    const p = placeOf(s, files, notes);
    return p !== null && p.file === file && p.region === region;
  });
}

/** Identity of a step that survives rebuilding the sequence (new notes, watch-mode updates). */
export function stepKey(s: Step): string {
  if (s.kind === "tour") return s.step.kind === "note" ? `note:${s.step.note}` : `op:${s.step.file}:${s.step.op}`;
  return `${s.kind}:${s.file}:${s.region}`;
}

/** What the counter calls the step's part of the sequence. */
export function stepLabel(s: Step | undefined): string {
  if (!s) return "";
  return s.kind === "tour" ? "Tour" : s.kind === "uncovered" ? "Not covered" : "Change";
}
