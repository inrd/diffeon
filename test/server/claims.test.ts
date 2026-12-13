import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diffFile } from "../../src/engine/index.ts";
import { checkClaim, claimWarning, parseClaim } from "../../src/server/claims.ts";
import { carryNotes, parseNotesDocument } from "../../src/server/notes.ts";
import type { FileOps } from "../../src/types/ops.ts";

/** A fixture's ops, as the engine detects them (the claim checker never trusts the snapshot). */
function ops(name: string): FileOps {
  const read = (side: string) => readFileSync(join(import.meta.dir, "..", "fixtures", name, `${side}.ts`), "utf8");
  return { path: "a.ts", status: "modified", ...diffFile(read("before"), read("after"), { path: "a.ts" }) };
}
// pure-move: op-2 delete before L7, op-4 insert L13, op-5 pure move before L3-6 → after L14-17.
const pureMove = ops("pure-move");
// move-edit: the same, but op-5 is impure, with op-6 an edit inside it (after L16).
const moveEdit = ops("move-edit");
// rename-many: rename-only edits for count → tally (op-14, e.g. op-2 at L2) and counters → tallyers
// (op-15, op-12 at L21-22); op-10 at L17 is a real edit.
const renames = ops("rename-many");
// whitespace-indent: shifts op-3 (after L3-6) and op-6 (L9), inserts op-2 (L2) and op-4 (L7).
const indent = ops("whitespace-indent");

const L = (start: number, end = start) => ({ start, end });

describe("checkClaim", () => {
  test("pure-move holds on a pure move, on either side", () => {
    expect(checkClaim({ kind: "pure-move" }, pureMove, "after", L(14, 17))).toEqual({ holds: true, found: "op-5 is a pure move (L14-17)", ops: ["op-5"] });
    expect(checkClaim({ kind: "pure-move" }, pureMove, "before", L(3, 6)).holds).toBe(true);
  });

  test("pure-move fails on a move with an edit inside, and says so", () => {
    expect(checkClaim({ kind: "pure-move" }, moveEdit, "after", L(14, 17))).toEqual({
      holds: false,
      found: "op-5 is a move with changes inside (op-6) (L14-17)",
      ops: ["op-5"],
    });
  });

  test("pure-move fails when the lines also cover an insertion, or nothing moved", () => {
    const r = checkClaim({ kind: "pure-move" }, pureMove, "after", L(13, 17));
    expect(r.holds).toBe(false);
    expect(r.found).toBe("op-4 is an insertion (L13)");
    expect(checkClaim({ kind: "pure-move" }, pureMove, "after", L(1, 2))).toEqual({ holds: false, found: "nothing changed here", ops: [] });
    expect(checkClaim({ kind: "pure-move" }, indent, "after", L(3, 6)).found).toBe("op-3 is a whitespace change (L3-6)");
  });

  test("rename holds on rename-only edits, and checks from/to when given", () => {
    expect(checkClaim({ kind: "rename" }, renames, "after", L(2))).toEqual({ holds: true, found: "op-2 is a rename-only edit, count → tally (L2)", ops: ["op-2"] });
    expect(checkClaim({ kind: "rename", from: "count", to: "tally" }, renames, "after", L(2)).holds).toBe(true);
    expect(checkClaim({ kind: "rename", to: "tally" }, renames, "after", L(21, 22))).toEqual({
      holds: false,
      found: "op-12 is a rename-only edit, counters → tallyers (L21-22)",
      ops: ["op-12"],
    });
  });

  test("rename fails on a real edit, and where nothing was renamed", () => {
    expect(checkClaim({ kind: "rename" }, renames, "after", L(17)).found).toBe("op-10 is an edit (L17)");
    expect(checkClaim({ kind: "rename" }, renames, "after", L(3, 4))).toEqual({ holds: false, found: "no rename here; nothing changed", ops: [] });
    expect(checkClaim({ kind: "rename", from: "x" }, indent, "after", L(9)).found).toBe("no rename x → … here, only: op-6 is a whitespace change (L9)");
  });

  test("whitespace-only allows shifts and nothing else; unchanged allows nothing", () => {
    expect(checkClaim({ kind: "whitespace-only" }, indent, "after", L(3, 6)).holds).toBe(true);
    expect(checkClaim({ kind: "whitespace-only" }, indent, "after", L(1, 6)).found).toBe("op-2 is an insertion (L2)");
    expect(checkClaim({ kind: "unchanged" }, indent, "after", L(1)).holds).toBe(true);
    expect(checkClaim({ kind: "unchanged" }, indent, "after", L(3, 6)).found).toBe("op-3 is a whitespace change (L3-6)");
  });

  test("a long list of contradicting ops is cut short", () => {
    const r = checkClaim({ kind: "unchanged" }, renames, "after", L(1, 22));
    expect(r.holds).toBe(false);
    expect(r.found.split("; ")).toHaveLength(4);
    expect(r.found.endsWith("; 3 more")).toBe(true);
  });
});

describe("claims on notes", () => {
  test("parseClaim checks the kind and the rename names", () => {
    expect(parseClaim({ kind: "pure-move", extra: 1 }, "c")).toEqual({ kind: "pure-move" });
    expect(parseClaim({ kind: "rename", from: "a" }, "c")).toEqual({ kind: "rename", from: "a" });
    expect(parseClaim({ kind: "moved" }, "c")).toBe("c.kind must be one of unchanged, whitespace-only, pure-move, rename");
    expect(parseClaim("pure-move", "c")).toBe("c must be an object with a kind");
    expect(parseClaim({ kind: "rename", to: "" }, "c")).toStartWith("c.to must be a non-empty string");
  });

  test("a sidecar note carries its claim and the check; a bad claim refuses the document", () => {
    const r = parseNotesDocument({ version: 1, notes: [{ id: "m", file: "a.ts", op: "op-5", body: "x", claim: { kind: "pure-move" } }] }, [moveEdit]);
    if (typeof r === "string") throw new Error(r);
    expect(r.notes[0]!.claim).toEqual({ kind: "pure-move" });
    expect(r.notes[0]!.check?.holds).toBe(false);
    expect(claimWarning(r.notes[0]!)).toBe("warning: note m claims pure-move, but op-5 is a move with changes inside (op-6) (L14-17)");
    expect(parseNotesDocument({ version: 1, notes: [{ file: "a.ts", op: "op-5", body: "x", claim: { kind: "nope" } }] }, [moveEdit])).toStartWith("notes[0].claim.kind");
  });

  test("a note without a claim has no check and no warning", () => {
    const r = parseNotesDocument({ version: 1, notes: [{ id: "m", file: "a.ts", op: "op-5", body: "x" }] }, [pureMove]);
    if (typeof r === "string") throw new Error(r);
    expect("check" in r.notes[0]!).toBe(false);
    expect(claimWarning(r.notes[0]!)).toBeNull();
  });

  test("watch mode checks the claim again against the new ops, and drops it from outdated notes", () => {
    const r = parseNotesDocument({ version: 1, notes: [{ id: "m", file: "a.ts", lines: L(14, 17), body: "x", claim: { kind: "pure-move" } }] }, [pureMove]);
    if (typeof r === "string") throw new Error(r);
    expect(r.notes[0]!.check?.holds).toBe(true);
    // The same lines, now with an edit inside the moved block.
    const kept = carryNotes(r, (_f, _s, lines) => lines, [moveEdit]);
    expect(kept.notes[0]!.check?.holds).toBe(false);
    const gone = carryNotes(r, () => null, [moveEdit]);
    expect(gone.notes[0]!.outdated).toBe(true);
    expect(gone.notes[0]!.claim).toEqual({ kind: "pure-move" });
    expect("check" in gone.notes[0]!).toBe(false);
  });
});
