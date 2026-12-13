import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadFixtures } from "../helpers/fixtures.ts";
import { checkInvariants } from "../helpers/invariants.ts";
import { diffAs } from "../helpers/syntax.ts";

// Expected ops live next to each fixture as expected.json, so changes are reviewable in a diff.
// They are what the CLI computes: with tree-sitter tokens for every fixture language.
// Regenerate after an intended engine change with: UPDATE_FIXTURES=1 bun test
const update = process.env.UPDATE_FIXTURES === "1";
const fixtures = await loadFixtures();

describe("fixture ops", () => {
  for (const f of fixtures) {
    test(f.name, async () => {
      const result = diffAs(f.before, f.after, f.path).diff;
      checkInvariants(f.before, f.after, result);
      const file = join(f.dir, "expected.json");
      const json = JSON.stringify(result, null, 2) + "\n";
      if (update || !existsSync(file)) {
        if (!update) throw new Error(`missing ${file}; run UPDATE_FIXTURES=1 bun test`);
        await Bun.write(file, json);
      }
      expect(json).toBe(await Bun.file(file).text());
    });
  }
});

/** Facts about each case that must hold whatever the exact snapshot says. */
describe("fixture expectations", () => {
  const get = (name: string) => {
    const f = fixtures.find((x) => x.name === name)!;
    return diffAs(f.before, f.after, f.path).diff;
  };

  test("pure move: one pure move, no edits", () => {
    const r = get("pure-move");
    const moves = r.ops.filter((o) => o.kind === "move");
    expect(moves.length).toBe(1);
    expect(moves[0]!.kind === "move" && moves[0]!.pure).toBe(true);
    expect(r.summary.ops.edit).toBe(0);
    expect(r.summary.changedLines).toEqual({ deleted: 0, inserted: 0 });
  });

  test("move + edit: the move is impure and contains the edit", () => {
    const r = get("move-edit");
    const move = r.ops.find((o) => o.kind === "move")!;
    expect(move.kind === "move" && move.pure).toBe(false);
    const edit = r.ops.find((o) => o.kind === "edit")!;
    expect(edit.parent).toBe(move.id);
  });

  test("rename across many sites", () => {
    const r = get("rename-many");
    const rename = r.ops.find((o) => o.kind === "rename" && o.from === "count");
    expect(rename?.kind === "rename" && rename.to).toBe("tally");
    expect(rename?.kind === "rename" && rename.sites.length).toBeGreaterThanOrEqual(4);
    expect(r.summary.changedLines).toEqual({ deleted: 0, inserted: 0 });
  });

  test("repetitive rows pair with their own row", () => {
    const r = get("repetitive");
    const edits = r.ops.filter((o) => o.kind === "edit");
    expect(edits.map((e) => [e.before!.start, e.after!.start])).toEqual([[4, 4], [15, 15]]);
    expect(r.summary.ops.move).toBe(0);
  });

  test("split and merge are matched", () => {
    const r = get("split-merge");
    const shift = r.ops.find((o) => o.kind === "shift");
    expect(shift?.kind === "shift" && shift.pairs.map((p) => [p.before, p.after])).toEqual([
      [{ start: 2, end: 2 }, { start: 2, end: 3 }],
      [{ start: 3, end: 4 }, { start: 4, end: 4 }],
    ]);
    const edit = r.ops.find((o) => o.kind === "edit");
    expect(edit?.kind === "edit" && edit.pairs[0]!.shape).toBe("split");
  });

  test("full rewrite is delete + insert, not a pile of weak edits", () => {
    const r = get("rewrite-function");
    expect(r.summary.ops.edit).toBe(0);
    expect(r.summary.ops.delete).toBe(1);
    expect(r.summary.ops.insert).toBe(1);
  });

  test("whitespace-only changes are shifts", () => {
    const r = get("whitespace-indent");
    expect(r.summary.ops.edit).toBe(0);
    expect(r.summary.ops.shift).toBeGreaterThan(0);
    expect(r.summary.changedLines).toEqual({ deleted: 0, inserted: 2 });
  });

  test("empty files", () => {
    expect(get("empty-to-content").ops.map((o) => o.kind)).toEqual(["insert"]);
    expect(get("content-to-empty").ops.map((o) => o.kind)).toEqual(["delete"]);
    expect(get("empty-to-content").before).toEqual({ lines: 0, eol: "none", finalNewline: false });
  });

  test("rename inside comments and template strings (syntax tokens)", () => {
    const r = get("rename-in-comments");
    expect(r.syntax).toBe("typescript");
    const rename = r.ops.find((o) => o.kind === "rename");
    expect(rename?.kind === "rename" && [rename.from, rename.to, rename.sites.length]).toEqual(["limit", "capacity", 7]);
    expect(r.ops.filter((o) => o.kind === "edit").every((o) => o.kind === "edit" && o.renameOnly)).toBe(true);
    expect(r.summary.changedLines).toEqual({ deleted: 0, inserted: 0 });
  });

  test("a closing brace follows its own block (syntax structure)", () => {
    const r = get("wrap-block");
    // Before line 6 closes the `for word` loop; after line 8 does (line 7 closes the new `if let`).
    const closer = r.ops.find((o) => o.kind === "shift" && o.before.start === 6);
    expect(closer?.after).toEqual({ start: 8, end: 8 });
  });

  test("CRLF input", () => {
    const r = get("crlf");
    expect(r.before.eol).toBe("crlf");
    expect(r.after.eol).toBe("crlf");
    expect(r.summary.classic).toEqual({ deleted: 2, added: 2 });
    expect(r.ops.filter((o) => o.kind !== "same").map((o) => o.kind)).toEqual(["edit"]);
  });
});
