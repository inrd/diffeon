import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diffFile } from "../../src/engine/index.ts";
import { carryNotes, parseFocus, parseNote, parseNotesDocument } from "../../src/server/notes.ts";
import { startServer, type ReviewServer } from "../../src/server/server.ts";
import { newSessionId } from "../../src/server/sessions.ts";
import type { FileOps } from "../../src/types/ops.ts";
import type { ChangesetMessage, ServerMessage } from "../../src/types/session.ts";

const fixture = (side: "before" | "after") => readFileSync(join(import.meta.dir, "..", "fixtures", "pure-move", `${side}.ts`), "utf8");
const before = fixture("before");
const after = fixture("after");
// 17 lines on each side. op-2: delete before L7. op-5: move before L3–6 → after L14–17.
const file: FileOps = { path: "src/move.ts", oldPath: "lib/move.ts", status: "renamed", ...diffFile(before, after, { path: "src/move.ts" }) };
const files = [file];

describe("parseNotesDocument", () => {
  test("resolves anchors: lines default to the after side, an op gives its lines, ids are assigned", () => {
    const r = parseNotesDocument(
      {
        version: 1,
        notes: [
          { file: "src/move.ts", lines: { start: 14, end: 17 }, title: "Moved", body: "Pure move.", author: "agent" },
          { id: "why", file: "src/move.ts", op: "op-5", body: "See `parse`." },
          { file: "lib/move.ts", op: "op-2", body: "Blank line gone." },
          { file: "src/move.ts", side: "before", op: "op-5", body: "From here." },
        ],
        tour: ["why", { file: "src/move.ts", op: "op-5" }, "note-1"],
        extra: "ignored",
      },
      files,
    );
    if (typeof r === "string") throw new Error(r);
    expect(r.notes).toEqual([
      { id: "note-1", file: "src/move.ts", side: "after", lines: { start: 14, end: 17 }, title: "Moved", body: "Pure move.", author: "agent", origin: "sidecar" },
      { id: "why", file: "src/move.ts", side: "after", lines: { start: 14, end: 17 }, op: "op-5", body: "See `parse`.", origin: "sidecar" },
      // A delete has no after lines: the note falls back to its before side. Old paths map to the new one.
      { id: "note-3", file: "src/move.ts", side: "before", lines: { start: 7, end: 7 }, op: "op-2", body: "Blank line gone.", origin: "sidecar" },
      { id: "note-4", file: "src/move.ts", side: "before", lines: { start: 3, end: 6 }, op: "op-5", body: "From here.", origin: "sidecar" },
    ]);
    expect(r.tour).toEqual([
      { kind: "note", note: "why" },
      { kind: "op", file: "src/move.ts", op: "op-5", side: "after", lines: { start: 14, end: 17 } },
      { kind: "note", note: "note-1" },
    ]);
  });

  test("generated ids skip ids that notes ask for explicitly", () => {
    const r = parseNotesDocument({ version: 1, notes: [{ file: "src/move.ts", op: "op-5", body: "a" }, { id: "note-1", file: "src/move.ts", op: "op-5", body: "b" }] }, files);
    if (typeof r === "string") throw new Error(r);
    expect(r.notes.map((n) => n.id)).toEqual(["note-2", "note-1"]);
    // Otherwise a note's id is its place in the file.
    const plain = parseNotesDocument({ version: 1, notes: [{ id: "x", file: "src/move.ts", op: "op-5", body: "a" }, { file: "src/move.ts", op: "op-5", body: "b" }] }, files);
    expect(typeof plain !== "string" && plain.notes.map((n) => n.id)).toEqual(["x", "note-2"]);
  });

  test("an empty document is fine", () => {
    expect(parseNotesDocument({ version: 1 }, files)).toEqual({ notes: [], tour: [] });
  });

  test("keeps the changeset's title and description, trimmed; blank ones are dropped (SOL-210)", () => {
    expect(parseNotesDocument({ version: 1, title: " Pure move ", description: "\nMoved `parse` down.\n\nNothing else.\n" }, files)).toEqual({
      title: "Pure move",
      description: "Moved `parse` down.\n\nNothing else.",
      notes: [],
      tour: [],
    });
    expect(parseNotesDocument({ version: 1, title: " ", description: "" }, files)).toEqual({ notes: [], tour: [] });
  });

  test("watch mode carries the title and description over", () => {
    const r = parseNotesDocument({ version: 1, title: "T", description: "D" }, files);
    if (typeof r === "string") throw new Error(r);
    expect(carryNotes(r, (_f, _s, l) => l, files)).toMatchObject({ title: "T", description: "D" });
  });

  test.each([
    [[], "must be a JSON object"],
    [{ notes: [] }, '"version": 1'],
    [{ version: 2 }, '"version": 1'],
    [{ version: 1, notes: {} }, "notes must be an array"],
    [{ version: 1, notes: [{ file: "nope.ts", op: "op-1", body: "x" }] }, "notes[0].file 'nope.ts' is not a file"],
    [{ version: 1, notes: [{ file: "src/move.ts", body: "x" }] }, "notes[0] needs lines or op"],
    [{ version: 1, notes: [{ file: "src/move.ts", lines: { start: 1, end: 18 }, body: "x" }] }, "inside the after side of src/move.ts (1..17)"],
    [{ version: 1, notes: [{ file: "src/move.ts", lines: { start: 3, end: 2 }, body: "x" }] }, "notes[0].lines"],
    [{ version: 1, notes: [{ file: "src/move.ts", op: "op-99", body: "x" }] }, "notes[0].op is not an op"],
    [{ version: 1, notes: [{ file: "src/move.ts", side: "after", op: "op-2", body: "x" }] }, "no lines on the after side"],
    [{ version: 1, notes: [{ file: "src/move.ts", op: "op-5", body: "  " }] }, "notes[0].body must be a non-empty string"],
    [{ version: 1, notes: [{ file: "src/move.ts", op: "op-5", side: "left", body: "x" }] }, "side must be before or after"],
    [{ version: 1, notes: [{ file: "src/move.ts", op: "op-5", body: "x", title: 3 }] }, "notes[0].title"],
    [{ version: 1, notes: [{ id: "a b", file: "src/move.ts", op: "op-5", body: "x" }] }, "notes[0].id must match"],
    [{ version: 1, notes: [{ id: "a", file: "src/move.ts", op: "op-5", body: "x" }, { id: "a", file: "src/move.ts", op: "op-5", body: "y" }] }, "'a' is used twice"],
    [{ version: 1, tour: ["missing"] }, "tour[0] 'missing' is not the id of a note"],
    [{ version: 1, tour: [{ file: "src/move.ts", op: "op-42" }] }, "tour[0].op 'op-42' is not an op"],
    [{ version: 1, tour: [3] }, 'tour[0] must be a note id or {"file", "op"}'],
    [{ version: 1, title: 3 }, "title must be a string"],
    [{ version: 1, title: "x".repeat(201) }, "title must be a string of at most 200"],
    [{ version: 1, description: ["x"] }, "description must be a string"],
  ])("refuses %j", (doc, reason) => {
    const r = parseNotesDocument(doc, files);
    expect(typeof r).toBe("string");
    expect(r as string).toContain(reason);
  });
});

describe("parseNote (live) and parseFocus", () => {
  test("a live note may not reuse an id", () => {
    const taken = new Set(["a"]);
    expect(parseNote({ id: "a", file: "src/move.ts", op: "op-5", body: "x" }, files, "note", taken, "live", 2)).toContain("already used");
    const n = parseNote({ file: "src/move.ts", lines: { start: 2, end: 2 }, body: "x" }, files, "note", taken, "live", 2);
    expect(n).toMatchObject({ id: "note-2", origin: "live" });
    expect([...taken]).toEqual(["a", "note-2"]);
  });

  test("focus resolves the file and checks the line on its side", () => {
    expect(parseFocus({ file: "lib/move.ts" }, files)).toEqual({ file: "src/move.ts", side: "after" });
    expect(parseFocus({ file: "src/move.ts", line: 17, side: "before" }, files)).toEqual({ file: "src/move.ts", side: "before", line: 17 });
    expect(parseFocus({ file: "src/move.ts", line: 18 }, files)).toContain("1..17");
    expect(parseFocus({ file: "x" }, files)).toContain("not a file");
    expect(parseFocus({ file: "src/move.ts", side: "up" }, files)).toContain("side");
  });
});

describe("server: notes and focus endpoints", () => {
  const session = newSessionId();
  const message: ChangesetMessage = { version: 1, type: "changeset", session, source: { before: "HEAD", after: "worktree" }, files: [{ ops: file, before, after }] };
  const sidecar = parseNotesDocument({ version: 1, title: "Move", description: "Why it moved.", notes: [{ id: "intro", file: "src/move.ts", op: "op-5", body: "Hello" }], tour: ["intro"] }, files);
  let server: ReviewServer;
  let base: string;
  beforeAll(() => {
    if (typeof sidecar === "string") throw new Error(sidecar);
    server = startServer({ session, message, port: 0, notes: sidecar });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => server.stop());

  /** A browser tab: collects every message the server sends it. */
  function tab() {
    const got: ServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?session=${session}`);
    const waitFor = (pred: (m: ServerMessage) => boolean) =>
      new Promise<ServerMessage>((resolve) => {
        const hit = got.find(pred);
        if (hit) return resolve(hit);
        ws.addEventListener("message", (e) => {
          const m = JSON.parse(String(e.data)) as ServerMessage;
          if (pred(m)) resolve(m);
        });
      });
    ws.addEventListener("message", (e) => got.push(JSON.parse(String(e.data)) as ServerMessage));
    return { ws, got, waitFor };
  }
  const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  test("a new tab gets the changeset, then the sidecar notes and tour", async () => {
    const t = tab();
    const m = await t.waitFor((m) => m.type === "notes");
    expect(t.got[0]!.type).toBe("changeset");
    expect(m).toEqual({
      version: 1,
      type: "notes",
      notes: [{ id: "intro", file: "src/move.ts", side: "after", lines: { start: 14, end: 17 }, op: "op-5", body: "Hello", origin: "sidecar" }],
      tour: [{ kind: "note", note: "intro" }],
      title: "Move",
      description: "Why it moved.",
    });
    t.ws.close();
  });

  test("POST /api/note adds a note, answers it, and pushes every note to open tabs", async () => {
    const t = tab();
    await t.waitFor((m) => m.type === "notes");
    const res = await postJson(`/api/note?session=${session}`, { file: "src/move.ts", lines: { start: 1, end: 1 }, body: "Imports", author: "bot" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      version: 1,
      session,
      note: { id: "note-2", file: "src/move.ts", side: "after", lines: { start: 1, end: 1 }, body: "Imports", author: "bot", origin: "live" },
    });
    const pushed = await t.waitFor((m) => m.type === "notes" && m.added === "note-2");
    expect(pushed.type === "notes" && pushed.notes.map((n) => n.id)).toEqual(["intro", "note-2"]);
    t.ws.close();
  });

  test("an invalid note is a 400 with a reason, and changes nothing", async () => {
    const res = await postJson(`/api/note?session=${session}`, { file: "src/move.ts", lines: { start: 40, end: 40 }, body: "x" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ version: 1, error: { code: "invalid_note", message: expect.stringContaining("1..17") } });
    expect((await postJson(`/api/note?session=${session}`, { file: "src/move.ts", op: "op-5", body: "x", id: "intro" })).status).toBe(400);
  });

  test("POST /api/focus tells open tabs to jump and replays to tabs that open later", async () => {
    const t = tab();
    await t.waitFor((m) => m.type === "notes");
    const res = await postJson(`/api/focus?session=${session}`, { file: "src/move.ts", line: 15 });
    expect(await res.json()).toEqual({ version: 1, session, file: "src/move.ts", side: "after", line: 15, browsers: 1 });
    expect(await t.waitFor((m) => m.type === "focus")).toEqual({ version: 1, type: "focus", file: "src/move.ts", side: "after", line: 15 });
    t.ws.close();
    const late = tab();
    expect(await late.waitFor((m) => m.type === "focus")).toMatchObject({ file: "src/move.ts", line: 15 });
    late.ws.close();
    expect((await postJson(`/api/focus?session=${session}`, { file: "nope" })).status).toBe(400);
  });

  test("the endpoints need the session, POST, a JSON content type and no foreign origin", async () => {
    expect((await postJson(`/api/note?session=0000000000000000`, {})).status).toBe(404);
    expect((await fetch(`${base}/api/note?session=${session}`)).status).toBe(405);
    const form = await fetch(`${base}/api/note?session=${session}`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(form.status).toBe(415);
    expect((await postJson(`/api/focus?session=${session}`, { file: "src/move.ts" }, { Origin: "http://evil.example" })).status).toBe(403);
    const notJson = await fetch(`${base}/api/focus?session=${session}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    expect(notJson.status).toBe(400);
  });
});
