import type { Side } from "../types/comments.ts";
import { CLAIM_KINDS, NOTE_LIMITS, type Claim, type ClaimCheck, type Note } from "../types/notes.ts";
import type { FileOps, LineRange, Op } from "../types/ops.ts";

/**
 * Checks what a note claims about its lines (Claim) against the ops the engine detected there. The
 * engine never sees the claim, so it is an independent witness: a tour can't call an edit a pure
 * move without the human being told. Pure: no I/O.
 */

/** One stderr line for a note whose claim doesn't hold, or null. */
export function claimWarning(n: Note): string | null {
  if (!n.claim || !n.check || n.check.holds) return null;
  const what = n.claim.kind === "rename" && (n.claim.from !== undefined || n.claim.to !== undefined) ? `rename ${n.claim.from ?? "…"} → ${n.claim.to ?? "…"}` : n.claim.kind;
  return `warning: note ${n.id} claims ${what}, but ${n.check.found}`;
}

/** Parses the `claim` of a note (already JSON-decoded). */
export function parseClaim(raw: unknown, at: string): Claim | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return `${at} must be an object with a kind`;
  const c = raw as Record<string, unknown>;
  const kind = CLAIM_KINDS.find((k) => k === c.kind);
  if (!kind) return `${at}.kind must be one of ${CLAIM_KINDS.join(", ")}`;
  if (kind !== "rename") return { kind };
  const out: Claim = { kind };
  for (const k of ["from", "to"] as const) {
    const v = c[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || v.trim() === "" || v.length > NOTE_LIMITS.short) return `${at}.${k} must be a non-empty string of at most ${NOTE_LIMITS.short} characters`;
    out[k] = v;
  }
  return out;
}

/** Checks `claim` against the top-level ops of `file` that cover `lines` on `side`. */
export function checkClaim(claim: Claim, file: FileOps, side: Side, lines: LineRange): ClaimCheck {
  const covering = file.ops.filter((o) => o.parent === undefined && o.kind !== "same" && overlaps(o[side], lines));
  const renames = new Map(file.ops.flatMap((o) => (o.kind === "rename" ? [[o.id, o] as const] : [])));
  /** The renames an edit's swaps belong to, as "from → to". */
  const renamesIn = (o: Extract<Op, { kind: "edit" }>) => {
    const ids = new Set(o.pairs.flatMap((p) => p.tokens.flatMap((t) => (t.kind === "swap" && t.rename ? [t.rename] : []))));
    return [...ids].flatMap((id) => {
      const r = renames.get(id);
      return r ? [{ from: r.from, to: r.to }] : [];
    });
  };
  const named = (r: { from: string; to: string }) =>
    claim.kind === "rename" && (claim.from === undefined || claim.from === r.from) && (claim.to === undefined || claim.to === r.to);

  const allowed = (o: Op): boolean => {
    switch (claim.kind) {
      case "unchanged":
        return false;
      case "whitespace-only":
        return o.kind === "shift";
      case "pure-move":
        return o.kind === "move" && o.pure;
      case "rename":
        return o.kind === "shift" || (o.kind === "edit" && o.renameOnly && renamesIn(o).every(named));
    }
  };
  const describe = (o: Op): string => {
    const where = o[side] ? ` (${side === "before" ? "before " : ""}${rangeLabel(o[side]!)})` : "";
    switch (o.kind) {
      case "shift":
        return `${o.id} is a whitespace change${where}`;
      case "move":
        return o.pure ? `${o.id} is a pure move${where}` : `${o.id} is a move with changes inside (${o.children.join(", ")})${where}`;
      case "edit": {
        if (!o.renameOnly) return `${o.id} is an edit${where}`;
        return `${o.id} is a rename-only edit, ${renamesIn(o).map((r) => `${r.from} → ${r.to}`).join(", ")}${where}`;
      }
      case "insert":
        return `${o.id} is an insertion${where}`;
      case "delete":
        return `${o.id} is a deletion${where}`;
      default:
        return `${o.id} is a ${o.kind}${where}`;
    }
  };
  const list = (ops: Op[]) => (ops.length > 4 ? [...ops.slice(0, 3).map(describe), `${ops.length - 3} more`] : ops.map(describe)).join("; ");

  const ids = covering.map((o) => o.id);
  const wrong = covering.filter((o) => !allowed(o));
  if (wrong.length) return { holds: false, found: list(wrong), ops: ids };
  // The claims that say something happened need it to have happened here.
  // (Every op left is allowed, so for pure-move an empty list is the only way to have no move.)
  if (claim.kind === "pure-move" && !covering.length) return { holds: false, found: "nothing changed here", ops: ids };
  if (claim.kind === "rename" && !covering.some((o) => o.kind === "edit" && renamesIn(o).length > 0)) {
    const what = claim.from !== undefined || claim.to !== undefined ? `no rename ${claim.from ?? "…"} → ${claim.to ?? "…"} here` : "no rename here";
    return { holds: false, found: covering.length ? `${what}, only: ${list(covering)}` : `${what}; nothing changed`, ops: ids };
  }
  return { holds: true, found: covering.length ? list(covering) : "nothing changed here", ops: ids };
}

function overlaps(r: LineRange | null, lines: LineRange): boolean {
  return r !== null && r.start <= lines.end && lines.start <= r.end;
}

const rangeLabel = (r: LineRange) => (r.start === r.end ? `L${r.start}` : `L${r.start}-${r.end}`);
