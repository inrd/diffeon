import type { Server, ServerWebSocket } from "bun";
import { carrier } from "../engine/anchors.ts";
import page from "../ui/index.html";
import type { ReviewDocument } from "../types/comments.ts";
import { NOTE_LIMITS, type FocusResult, type NoteResult } from "../types/notes.ts";
import type { ChangesetMessage, ClosedUnsent, FocusMessage, NotesMessage, ServerMessage } from "../types/session.ts";
import { FORMAT_VERSION } from "../types/version.ts";
import { carryNotes, parseFocus, parseNote, type NotesState } from "./notes.ts";
import { parseReviewDraft } from "./review.ts";

export interface ServerOptions {
  session: string;
  message: ChangesetMessage;
  /** 0 picks a free port. */
  port?: number;
  hostname?: string;
  /** Notes and tour from the `--notes` sidecar, already checked with parseNotesDocument. */
  notes?: NotesState;
  /**
   * Told whenever the review waiting for the next `wait` changes: the new review, or null once a
   * `wait` has taken it. `diffeon` persists it here so it outlives the process (SOL-202).
   */
  onPending?: (review: ReviewDocument | null) => void;
}

export interface ReviewServer {
  url: string;
  port: number;
  session: string;
  /**
   * Replaces the changeset (watch mode): open tabs get the new changeset, then the notes and tour
   * carried over to it (carryNotes). A stored `focus` that no longer fits is forgotten. A review
   * already sent is not touched.
   */
  update(message: ChangesetMessage): void;
  /** Ends the session: blocked `wait` calls are told it closed unsent, then the server stops. */
  stop(): Promise<void>;
}

interface SocketData {
  session: string;
}

const UI_TOPIC = "ui";
const ENDPOINTS = new Set(["/ws", "/api/wait", "/api/note", "/api/focus"]);
const NOTE_LIMIT = NOTE_LIMITS.notes;

/** Largest JSON body `POST /api/note` and `/api/focus` accept, in bytes. */
const MAX_BODY = 256 * 1024;

/**
 * Serves the bundled UI, pushes the changeset and the agent's notes over a WebSocket, takes the
 * human's review back on the same socket and hands it to `diffeon wait` (`POST /api/wait`, a long
 * poll). `diffeon note` and `diffeon focus` post to `/api/note` and `/api/focus`. Binds to
 * loopback only. Every endpoint needs the session id, and is refused to other origins and to
 * unexpected Host headers (DNS rebinding), so other web pages can neither read the code under
 * review, take the review, nor write notes. The POST endpoints also require a JSON content type,
 * which a cross-site form cannot send.
 */
export function startServer(opts: ServerOptions): ReviewServer {
  const hostname = opts.hostname ?? "127.0.0.1";
  let message = opts.message;
  let payload = JSON.stringify(message);
  let port = 0;
  const allowedHost = (host: string | null) => host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;

  /** A sent review no `wait` has picked up yet. A newer send replaces it. */
  let pending: ReviewDocument | null = null;
  /** Blocked `wait` calls; each gets the next review, or null when the session ends. */
  const waiters = new Set<(r: ReviewDocument | null) => void>();
  /** A `wait` has called this session at least once: an agent is listening (SOL-222). */
  let agentSeen = false;
  let stopping = false;
  let files = message.files.map((f) => f.ops);
  let notes: NotesState = { ...opts.notes, notes: [...(opts.notes?.notes ?? [])], tour: [...(opts.notes?.tour ?? [])] };
  const noteIds = new Set(notes.notes.map((n) => n.id));
  /** The last `focus` request, replayed to tabs that open later. */
  let focus: FocusMessage | null = null;

  const send = (ws: ServerWebSocket<SocketData>, m: ServerMessage): void => {
    ws.send(JSON.stringify(m));
  };
  const waitingMessage = (): ServerMessage => ({ version: FORMAT_VERSION, type: "waiting", agents: waiters.size, agentSeen });
  const announceWaiting = () => {
    server.publish(UI_TOPIC, JSON.stringify(waitingMessage()));
  };

  const notesMessage = (added?: string): NotesMessage => ({
    version: FORMAT_VERSION,
    type: "notes",
    notes: notes.notes,
    tour: notes.tour,
    ...(notes.title !== undefined ? { title: notes.title } : {}),
    ...(notes.description !== undefined ? { description: notes.description } : {}),
    ...(added ? { added } : {}),
  });
  const badRequest = (code: string, message: string) => Response.json({ version: FORMAT_VERSION, error: { code, message } }, { status: 400 });

  /** Reads a JSON request body, or answers why it can't. */
  async function jsonBody(req: Request): Promise<{ ok: true; value: unknown } | { ok: false; res: Response }> {
    if (req.method !== "POST") return { ok: false, res: new Response("use POST", { status: 405, headers: { Allow: "POST" } }) };
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
      return { ok: false, res: new Response("expected application/json", { status: 415 }) };
    const text = await req.text();
    if (text.length > MAX_BODY) return { ok: false, res: badRequest("too_large", "request body is too large") };
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      return { ok: false, res: badRequest("not_json", "request body is not JSON") };
    }
  }

  async function addNote(req: Request): Promise<Response> {
    const body = await jsonBody(req);
    if (!body.ok) return body.res;
    if (notes.notes.length >= NOTE_LIMIT) return badRequest("invalid_note", "this session has too many notes");
    const note = parseNote(body.value, files, "note", noteIds, "live", notes.notes.length + 1);
    if (typeof note === "string") return badRequest("invalid_note", note);
    notes.notes.push(note);
    server.publish(UI_TOPIC, JSON.stringify(notesMessage(note.id)));
    return Response.json({ version: FORMAT_VERSION, session: opts.session, note } satisfies NoteResult);
  }

  async function setFocus(req: Request): Promise<Response> {
    const body = await jsonBody(req);
    if (!body.ok) return body.res;
    const f = parseFocus(body.value, files);
    if (typeof f === "string") return badRequest("invalid_focus", f);
    focus = { version: FORMAT_VERSION, type: "focus", ...f };
    const browsers = server.subscriberCount(UI_TOPIC);
    server.publish(UI_TOPIC, JSON.stringify(focus));
    return Response.json({ version: FORMAT_VERSION, session: opts.session, ...f, browsers } satisfies FocusResult);
  }

  function receive(ws: ServerWebSocket<SocketData>, raw: string | Buffer): void {
    let msg: unknown;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return send(ws, { version: FORMAT_VERSION, type: "rejected", reason: "not JSON" });
    }
    const m = msg as { version?: unknown; type?: unknown; review?: unknown };
    if (m.version !== FORMAT_VERSION || m.type !== "review")
      return send(ws, { version: FORMAT_VERSION, type: "rejected", reason: "expected a version 1 review message" });
    const draft = parseReviewDraft(m.review, files, new Set(notes.notes.map((n) => n.id)));
    if (typeof draft === "string") return send(ws, { version: FORMAT_VERSION, type: "rejected", reason: draft });
    const doc: ReviewDocument = {
      version: FORMAT_VERSION,
      session: opts.session,
      source: message.source,
      sentAt: new Date().toISOString(),
      ...draft,
    };
    const delivered = waiters.size > 0;
    if (delivered) {
      for (const w of waiters) w(doc);
      waiters.clear();
      pending = null;
      announceWaiting();
    } else {
      pending = doc;
      opts.onPending?.(doc);
    }
    send(ws, { version: FORMAT_VERSION, type: "sent", sentAt: doc.sentAt, delivered });
  }

  function wait(req: Request, srv: Server<SocketData>): Response | Promise<Response> {
    if (req.method !== "POST") return new Response("use POST", { status: 405, headers: { Allow: "POST" } });
    const closed = () => Response.json({ version: FORMAT_VERSION, closed: true } satisfies ClosedUnsent, { status: 410 });
    if (!agentSeen && !stopping) {
      agentSeen = true;
      if (pending) announceWaiting();
    }
    if (pending) {
      const doc = pending;
      pending = null;
      opts.onPending?.(null);
      return Response.json(doc);
    }
    if (stopping) return closed();
    // A review can take as long as the human likes: no idle timeout on this request.
    srv.timeout(req, 0);
    return new Promise<Response>((resolve) => {
      const w = (doc: ReviewDocument | null) => resolve(doc ? Response.json(doc) : closed());
      waiters.add(w);
      announceWaiting();
      req.signal.addEventListener("abort", () => {
        if (waiters.delete(w)) announceWaiting();
      });
    });
  }

  const server: Server<SocketData> = Bun.serve<SocketData, "/">({
    hostname,
    port: opts.port ?? 0,
    development: false,
    // Never share a port with another diffeon (or anything else): a busy --port is an error.
    reusePort: false,
    routes: { "/": page },
    fetch(req, srv) {
      const url = new URL(req.url);
      if (!ENDPOINTS.has(url.pathname)) return new Response("not found", { status: 404 });
      const host = req.headers.get("host");
      const origin = req.headers.get("origin");
      if (!allowedHost(host) || (origin !== null && origin !== `http://${host}`)) return new Response("forbidden", { status: 403 });
      if (url.searchParams.get("session") !== opts.session) return new Response("unknown session", { status: 404 });
      if (url.pathname === "/api/wait") return wait(req, srv);
      if (url.pathname === "/api/note") return addNote(req);
      if (url.pathname === "/api/focus") return setFocus(req);
      if (srv.upgrade(req, { data: { session: opts.session } })) return undefined;
      return new Response("expected a WebSocket upgrade", { status: 426 });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
        ws.subscribe(UI_TOPIC);
        ws.send(payload);
        send(ws, notesMessage());
        if (focus) send(ws, focus);
        send(ws, waitingMessage());
      },
      message: receive,
    },
  });
  port = server.port ?? 0;
  return {
    url: `http://127.0.0.1:${port}/?session=${opts.session}`,
    port,
    session: opts.session,
    update(next: ChangesetMessage) {
      const prev = message.files.map((f) => ({ path: f.ops.path, before: f.before, after: f.after }));
      message = next;
      payload = JSON.stringify(next);
      files = next.files.map((f) => f.ops);
      notes = carryNotes(notes, carrier(prev, next.files.map((f) => ({ path: f.ops.path, before: f.before, after: f.after }))), files);
      if (focus) {
        const f = parseFocus({ file: focus.file, side: focus.side, ...(focus.line !== undefined ? { line: focus.line } : {}) }, files);
        focus = typeof f === "string" ? null : { version: FORMAT_VERSION, type: "focus", ...f };
      }
      server.publish(UI_TOPIC, payload);
      server.publish(UI_TOPIC, JSON.stringify(notesMessage()));
    },
    async stop() {
      stopping = true;
      for (const w of waiters) w(null);
      waiters.clear();
      // Let the 410 answers go out before connections are cut. A `wait` that misses it still
      // sees the connection drop, which it reads the same way.
      await Bun.sleep(50);
      await server.stop(true);
    },
  };
}
