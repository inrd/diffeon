import { describe, expect, test } from "bun:test";
import { diffFile } from "../../src/engine/index.ts";
import { parseReviewDraft } from "../../src/server/review.ts";
import { startServer } from "../../src/server/server.ts";
import { newSessionId } from "../../src/server/sessions.ts";
import type { ReviewDocument, ReviewDraft } from "../../src/types/comments.ts";
import type { FileOps } from "../../src/types/ops.ts";
import type { ChangesetMessage, ServerMessage } from "../../src/types/session.ts";

const before = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
const after = "const b = 2;\nconst a = 1;\nconst c = 4;\n";
const ops: FileOps = { path: "x.ts", status: "modified", ...diffFile(before, after, { path: "x.ts" }) };
const changedOp = ops.ops.find((o) => o.kind !== "same")!.id;

const draft: ReviewDraft = {
  verdict: "changes_requested",
  summary: "Almost.",
  comments: [{ file: "x.ts", side: "after", lines: { start: 3, end: 3 }, op: changedOp, body: "why 4?" }],
};

describe("parseReviewDraft", () => {
  test("keeps a comment's note when the session has that note, refuses an unknown one", () => {
    const withNote = { ...draft, comments: [{ ...draft.comments[0]!, note: "why" }] };
    expect(parseReviewDraft(withNote, [ops], new Set(["why"]))).toEqual(withNote);
    expect(parseReviewDraft(withNote, [ops])).toBe("comments[0].note is not the id of a note of this session");
    expect(typeof parseReviewDraft({ ...draft, comments: [{ ...draft.comments[0]!, note: 3 }] }, [ops], new Set(["why"]))).toBe("string");
    const old = { file: "gone.ts", side: "after", lines: { start: 1, end: 1 }, body: "x", outdated: true, note: "why" };
    expect(parseReviewDraft({ ...draft, comments: [old] }, [ops], new Set(["why"]))).toEqual({ ...draft, comments: [old] as never });
  });

  test("accepts a valid draft and drops unknown fields", () => {
    const raw = { ...draft, extra: 1, comments: [{ ...draft.comments[0], junk: true }] };
    expect(parseReviewDraft(raw, [ops])).toEqual(draft);
    expect(parseReviewDraft({ verdict: "approve", summary: "", comments: [] }, [ops])).toEqual({ verdict: "approve", summary: "", comments: [] });
  });

  test("keeps a commit action on an approval without comments, refuses it otherwise", () => {
    const commit = { verdict: "approve", summary: "say 'fix' in the message", comments: [], action: "commit" };
    expect(parseReviewDraft(commit, [ops])).toEqual(commit as ReviewDraft);
    expect(parseReviewDraft({ ...commit, verdict: "none" }, [ops])).toBe("action commit needs the verdict approve");
    expect(parseReviewDraft({ ...commit, verdict: "changes_requested" }, [ops])).toBe("action commit needs the verdict approve");
    expect(parseReviewDraft({ ...commit, comments: draft.comments }, [ops])).toBe("action commit cannot be sent with line comments");
    expect(parseReviewDraft({ ...commit, action: "push" }, [ops])).toBe("action must be one of commit");
    expect(parseReviewDraft({ ...commit, action: null }, [ops])).toBe("action must be one of commit");
  });

  test.each([
    ["not an object", null],
    ["bad verdict", { ...draft, verdict: "lgtm" }],
    ["summary not a string", { ...draft, summary: 3 }],
    ["comments not an array", { ...draft, comments: {} }],
    ["unknown file", { ...draft, comments: [{ ...draft.comments[0], file: "y.ts" }] }],
    ["bad side", { ...draft, comments: [{ ...draft.comments[0], side: "left" }] }],
    ["line 0", { ...draft, comments: [{ ...draft.comments[0], lines: { start: 0, end: 1 } }] }],
    ["reversed range", { ...draft, comments: [{ ...draft.comments[0], lines: { start: 3, end: 2 } }] }],
    ["past the end", { ...draft, comments: [{ ...draft.comments[0], lines: { start: 3, end: 4 } }] }],
    ["fractional line", { ...draft, comments: [{ ...draft.comments[0], lines: { start: 1.5, end: 2 } }] }],
    ["unknown op", { ...draft, comments: [{ ...draft.comments[0], op: "op-999" }] }],
    ["empty body", { ...draft, comments: [{ ...draft.comments[0], body: "  " }] }],
  ])("refuses %s", (_, raw) => {
    expect(typeof parseReviewDraft(raw, [ops])).toBe("string");
  });
});

const message = (session: string): ChangesetMessage => ({
  version: 1,
  type: "changeset",
  session,
  source: { before: "HEAD", after: "worktree" },
  files: [{ ops, before, after }],
});

/** A fake browser: collects server messages, sends a review. */
async function browser(port: number, session: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?session=${session}`);
  const inbox: ServerMessage[] = [];
  let notify = () => {};
  ws.onmessage = (e) => {
    inbox.push(JSON.parse(String(e.data)) as ServerMessage);
    notify();
  };
  await new Promise((r) => (ws.onopen = r));
  const next = async <T extends ServerMessage["type"]>(type: T): Promise<Extract<ServerMessage, { type: T }>> => {
    for (;;) {
      const i = inbox.findIndex((m) => m.type === type);
      if (i >= 0) return inbox.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
      await new Promise<void>((r) => (notify = r));
    }
  };
  return { ws, next, send: (review: unknown) => ws.send(JSON.stringify({ version: 1, type: "review", review })) };
}

const waitUrl = (port: number, session: string) => `http://127.0.0.1:${port}/api/wait?session=${session}`;

describe("review loop on the server", () => {
  test("a blocked wait gets the review when it is sent; the UI hears about the waiter", async () => {
    const session = newSessionId();
    const server = startServer({ session, message: message(session), port: 0 });
    try {
      const b = await browser(server.port, session);
      expect((await b.next("changeset")).files.length).toBe(1);
      expect(await b.next("waiting")).toMatchObject({ agents: 0, agentSeen: false });
      const waiting = fetch(waitUrl(server.port, session), { method: "POST" });
      expect(await b.next("waiting")).toMatchObject({ agents: 1, agentSeen: true });
      b.send(draft);
      const ack = await b.next("sent");
      expect(ack.delivered).toBe(true);
      const res = await waiting;
      expect(res.status).toBe(200);
      const doc = (await res.json()) as ReviewDocument;
      expect(doc).toEqual({ version: 1, session, source: { before: "HEAD", after: "worktree" }, sentAt: ack.sentAt, ...draft });
      // Once an agent has waited, it stays known: "Commit & close" stays offered (SOL-222).
      expect(await b.next("waiting")).toMatchObject({ agents: 0, agentSeen: true });
      b.ws.close();
    } finally {
      await server.stop();
    }
  });

  test("a review sent before anyone waits is kept for the next wait, once", async () => {
    const session = newSessionId();
    const persisted: (string | null)[] = [];
    const onPending = (r: ReviewDocument | null) => persisted.push(r ? r.summary : null);
    const server = startServer({ session, message: message(session), port: 0, onPending });
    try {
      const b = await browser(server.port, session);
      b.send({ verdict: "approve", summary: "first", comments: [] });
      expect((await b.next("sent")).delivered).toBe(false);
      b.send({ verdict: "approve", summary: "second", comments: [] });
      await b.next("sent");
      const res = await fetch(waitUrl(server.port, session), { method: "POST" });
      expect(((await res.json()) as ReviewDocument).summary).toBe("second");
      // Each undelivered review is handed over for persisting, and dropped once taken.
      expect(persisted).toEqual(["first", "second", null]);
      // Consumed: the next wait blocks until the session ends.
      const again = fetch(waitUrl(server.port, session), { method: "POST" });
      await b.next("waiting");
      b.ws.close();
      await server.stop();
      const closed = await again.then(
        (r) => r.status,
        () => "dropped",
      );
      expect([410, "dropped"]).toContain(closed);
    } finally {
      await server.stop();
    }
  });

  test("a wait that takes a pending review tells the UI an agent is there, and later tabs too", async () => {
    const session = newSessionId();
    const server = startServer({ session, message: message(session), port: 0 });
    try {
      const b = await browser(server.port, session);
      expect((await b.next("waiting")).agentSeen).toBe(false);
      b.send({ verdict: "approve", summary: "", comments: [] });
      expect((await b.next("sent")).delivered).toBe(false);
      expect((await fetch(waitUrl(server.port, session), { method: "POST" })).status).toBe(200);
      expect(await b.next("waiting")).toMatchObject({ agents: 0, agentSeen: true });
      const later = await browser(server.port, session);
      expect((await later.next("waiting")).agentSeen).toBe(true);
      b.ws.close();
      later.ws.close();
    } finally {
      await server.stop();
    }
  });

  test("stop answers blocked waits with 410 closed", async () => {
    const session = newSessionId();
    const server = startServer({ session, message: message(session), port: 0 });
    const b = await browser(server.port, session);
    const waiting = fetch(waitUrl(server.port, session), { method: "POST" });
    await b.next("waiting");
    await b.next("waiting");
    await server.stop();
    const res = await waiting;
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ version: 1, closed: true });
  });

  test("a malformed review is rejected and nothing is queued", async () => {
    const session = newSessionId();
    const server = startServer({ session, message: message(session), port: 0 });
    try {
      const b = await browser(server.port, session);
      b.send({ ...draft, verdict: "ship it" });
      expect((await b.next("rejected")).reason).toContain("verdict");
      b.ws.send("not json");
      expect((await b.next("rejected")).reason).toBe("not JSON");
      const res = await Promise.race([fetch(waitUrl(server.port, session), { method: "POST" }), Bun.sleep(100).then(() => "blocked")]);
      expect(res).toBe("blocked");
      b.ws.close();
    } finally {
      await server.stop();
    }
  });

  test("/api/wait is POST only, needs the session, and refuses foreign origins", async () => {
    const session = newSessionId();
    const server = startServer({ session, message: message(session), port: 0 });
    try {
      expect((await fetch(waitUrl(server.port, session))).status).toBe(405);
      expect((await fetch(waitUrl(server.port, "0000000000000000"), { method: "POST" })).status).toBe(404);
      const foreign = await fetch(waitUrl(server.port, session), { method: "POST", headers: { Origin: "http://evil.example" } });
      expect(foreign.status).toBe(403);
    } finally {
      await server.stop();
    }
  });
});
