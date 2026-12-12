import { afterAll, describe, expect, test } from "bun:test";
import { carrier, diffFile } from "../../src/engine/index.ts";
import { carryNotes } from "../../src/server/notes.ts";
import { parseReviewDraft } from "../../src/server/review.ts";
import { startServer } from "../../src/server/server.ts";
import { newSessionId } from "../../src/server/sessions.ts";
import type { Note } from "../../src/types/notes.ts";
import type { FileOps } from "../../src/types/ops.ts";
import type { ChangesetMessage, NotesMessage, ReviewFile, ServerMessage } from "../../src/types/session.ts";

const file = (path: string, before: string, after: string): ReviewFile => ({
  ops: { path, status: "modified", ...diffFile(before, after, { path }) },
  before,
  after,
});
const v = (f: ReviewFile) => ({ path: f.ops.path, before: f.before, after: f.after });

const BEFORE = "function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n";
const AFTER1 = "function a() {\n  return 10;\n}\n\nfunction b() {\n  return 2;\n}\n";
// Two lines added on top, a's return rewritten again.
const AFTER2 = "// header\n\nfunction a() {\n  return 100;\n}\n\nfunction b() {\n  return 2;\n}\n";

describe("carryNotes", () => {
  const v1 = file("x.ts", BEFORE, AFTER1);
  const v2 = file("x.ts", BEFORE, AFTER2);
  const carry = carrier([v(v1)], [v(v2)]);
  const op1 = v1.ops.ops.find((o) => o.kind !== "same")!.id;
  const notes: Note[] = [
    { id: "b", file: "x.ts", side: "after", lines: { start: 5, end: 7 }, body: "b is fine", origin: "sidecar" },
    { id: "ret", file: "x.ts", side: "after", lines: { start: 2, end: 2 }, op: op1, body: "10?", origin: "live" },
    { id: "old", file: "x.ts", side: "before", lines: { start: 2, end: 2 }, body: "was 1", origin: "live" },
    { id: "gone", file: "y.ts", side: "after", lines: { start: 1, end: 1 }, body: "y", origin: "live" },
  ];

  test("lines follow their text, ops are resolved again, vanished anchors are outdated", () => {
    const out = carryNotes({ notes, tour: [] }, carry, [v2.ops]);
    const by = new Map(out.notes.map((n) => [n.id, n]));
    expect(by.get("b")!.lines).toEqual({ start: 7, end: 9 });
    expect(by.get("b")!.outdated).toBeUndefined();
    // Line 2 ("return 10") was rewritten again: nothing of it survived.
    expect(by.get("ret")).toMatchObject({ outdated: true, lines: { start: 2, end: 2 } });
    expect(by.get("ret")!.op).toBeUndefined();
    expect(by.get("old")!.lines).toEqual({ start: 2, end: 2 }); // the before side did not change
    expect(by.get("gone")!.outdated).toBe(true);
    // Outdated stays outdated.
    expect(carryNotes(out, carrier([v(v2)], [v(v2)]), [v2.ops]).notes.find((n) => n.id === "gone")!.outdated).toBe(true);
  });

  test("tour op stops follow their lines and are dropped once their change is gone", () => {
    const step = { kind: "op" as const, file: "x.ts", op: op1, side: "before" as const, lines: { start: 2, end: 2 } };
    const kept = carryNotes({ notes: [], tour: [step, { kind: "note", note: "b" }] }, carry, [v2.ops]);
    expect(kept.tour).toHaveLength(2);
    expect(kept.tour[0]).toMatchObject({ kind: "op", lines: { start: 2, end: 2 } });
    // Once the file is back to its original text, that line is no longer a change.
    const same = file("x.ts", BEFORE, BEFORE);
    const dropped = carryNotes(kept, carrier([v(v2)], [v(same)]), [same.ops]);
    expect(dropped.tour).toEqual([{ kind: "note", note: "b" }]);
  });
});

describe("parseReviewDraft with outdated comments", () => {
  const ops: FileOps = file("x.ts", BEFORE, AFTER1).ops;
  test("an outdated comment keeps its last anchor, even outside the changeset", () => {
    const c = { file: "gone.ts", side: "after", lines: { start: 40, end: 41 }, body: "this was odd", outdated: true };
    expect(parseReviewDraft({ verdict: "none", summary: "", comments: [c] }, [ops])).toEqual({ verdict: "none", summary: "", comments: [c] as never });
  });
  test.each([
    ["outdated must be true", { outdated: false }],
    ["no op on an outdated comment", { op: "op-1" }],
    ["bad lines", { lines: { start: 3, end: 1 } }],
  ])("refuses: %s", (_, patch) => {
    const c = { file: "x.ts", side: "after", lines: { start: 1, end: 1 }, body: "b", outdated: true, ...patch };
    expect(typeof parseReviewDraft({ verdict: "none", summary: "", comments: [c] }, [ops])).toBe("string");
  });
});

describe("server.update", () => {
  const session = newSessionId();
  const v1 = file("x.ts", BEFORE, AFTER1);
  const message: ChangesetMessage = { version: 1, type: "changeset", session, source: { before: "HEAD", after: "worktree" }, files: [v1], watching: true };
  const server = startServer({
    session,
    message,
    notes: { notes: [{ id: "b", file: "x.ts", side: "after", lines: { start: 5, end: 7 }, body: "b", origin: "sidecar" }], tour: [] },
  });
  afterAll(() => server.stop());

  test("pushes the new changeset and the carried notes to open tabs, and serves them to new ones", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?session=${session}`);
    const got: ServerMessage[] = [];
    let wake: (() => void) | null = null;
    ws.onmessage = (e) => {
      got.push(JSON.parse(String(e.data)) as ServerMessage);
      wake?.();
    };
    const until = async (n: number) => {
      while (got.length < n) await new Promise<void>((r) => (wake = r));
    };
    await until(3); // changeset, notes, waiting
    const v2 = file("x.ts", BEFORE, AFTER2);
    server.update({ ...message, files: [v2] });
    await until(5);
    const [cs, notes] = got.slice(3) as [ChangesetMessage, NotesMessage];
    expect(cs.type).toBe("changeset");
    expect(cs.files[0]!.after).toBe(AFTER2);
    expect(notes.type).toBe("notes");
    expect(notes.notes[0]!.lines).toEqual({ start: 7, end: 9 });
    ws.close();

    const late = new WebSocket(`ws://127.0.0.1:${server.port}/ws?session=${session}`);
    const first = await new Promise<ChangesetMessage>((r) => (late.onmessage = (e) => r(JSON.parse(String(e.data)) as ChangesetMessage)));
    late.close();
    expect(first.files[0]!.after).toBe(AFTER2);
  });

  test("notes and focus are checked against the new changeset", async () => {
    const post = (endpoint: string, body: unknown) =>
      fetch(`http://127.0.0.1:${server.port}/api/${endpoint}?session=${session}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    // AFTER2 has 9 lines; AFTER1 had 7.
    expect((await post("note", { file: "x.ts", lines: { start: 9, end: 9 }, body: "last line" })).status).toBe(200);
    expect((await post("note", { file: "x.ts", lines: { start: 10, end: 10 }, body: "past the end" })).status).toBe(400);
    expect((await post("focus", { file: "x.ts", line: 9 })).status).toBe(200);
    // A focus that no longer fits is not replayed to tabs opened after the update.
    server.update(message);
    const late = new WebSocket(`ws://127.0.0.1:${server.port}/ws?session=${session}`);
    const types: string[] = [];
    await new Promise<void>((r) => {
      late.onmessage = (e) => {
        types.push((JSON.parse(String(e.data)) as ServerMessage).type);
        if (types.includes("waiting")) r();
      };
    });
    late.close();
    expect(types).toEqual(["changeset", "notes", "waiting"]);
  });
});
