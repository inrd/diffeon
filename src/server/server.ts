import type { Server, ServerWebSocket } from "bun";
import page from "../ui/index.html";
import type { ReviewDocument } from "../types/comments.ts";
import type { ChangesetMessage, ClosedUnsent, ServerMessage } from "../types/session.ts";
import { FORMAT_VERSION } from "../types/version.ts";
import { parseReviewDraft } from "./review.ts";

export interface ServerOptions {
  session: string;
  message: ChangesetMessage;
  /** 0 picks a free port. */
  port?: number;
  hostname?: string;
}

export interface ReviewServer {
  url: string;
  port: number;
  session: string;
  /** Ends the session: blocked `wait` calls are told it closed unsent, then the server stops. */
  stop(): Promise<void>;
}

interface SocketData {
  session: string;
}

const UI_TOPIC = "ui";

/**
 * Serves the bundled UI, pushes the changeset over a WebSocket, takes the human's review back on
 * the same socket and hands it to `diffeon wait` (`POST /api/wait`, a long poll). Binds to
 * loopback only. Both endpoints need the session id, and are refused to other origins and to
 * unexpected Host headers (DNS rebinding), so other web pages can neither read the code under
 * review nor take the review.
 */
export function startServer(opts: ServerOptions): ReviewServer {
  const hostname = opts.hostname ?? "127.0.0.1";
  const payload = JSON.stringify(opts.message);
  let port = 0;
  const allowedHost = (host: string | null) => host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;

  /** A sent review no `wait` has picked up yet. A newer send replaces it. */
  let pending: ReviewDocument | null = null;
  /** Blocked `wait` calls; each gets the next review, or null when the session ends. */
  const waiters = new Set<(r: ReviewDocument | null) => void>();
  let stopping = false;

  const send = (ws: ServerWebSocket<SocketData>, m: ServerMessage): void => {
    ws.send(JSON.stringify(m));
  };
  const announceWaiting = () => {
    const m: ServerMessage = { version: FORMAT_VERSION, type: "waiting", agents: waiters.size };
    server.publish(UI_TOPIC, JSON.stringify(m));
  };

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
    const draft = parseReviewDraft(m.review, opts.message.files.map((f) => f.ops));
    if (typeof draft === "string") return send(ws, { version: FORMAT_VERSION, type: "rejected", reason: draft });
    const doc: ReviewDocument = {
      version: FORMAT_VERSION,
      session: opts.session,
      source: opts.message.source,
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
    }
    send(ws, { version: FORMAT_VERSION, type: "sent", sentAt: doc.sentAt, delivered });
  }

  function wait(req: Request, srv: Server<SocketData>): Response | Promise<Response> {
    if (req.method !== "POST") return new Response("use POST", { status: 405, headers: { Allow: "POST" } });
    const closed = () => Response.json({ version: FORMAT_VERSION, closed: true } satisfies ClosedUnsent, { status: 410 });
    if (pending) {
      const doc = pending;
      pending = null;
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
      if (url.pathname !== "/ws" && url.pathname !== "/api/wait") return new Response("not found", { status: 404 });
      const host = req.headers.get("host");
      const origin = req.headers.get("origin");
      if (!allowedHost(host) || (origin !== null && origin !== `http://${host}`)) return new Response("forbidden", { status: 403 });
      if (url.searchParams.get("session") !== opts.session) return new Response("unknown session", { status: 404 });
      if (url.pathname === "/api/wait") return wait(req, srv);
      if (srv.upgrade(req, { data: { session: opts.session } })) return undefined;
      return new Response("expected a WebSocket upgrade", { status: 426 });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
        ws.subscribe(UI_TOPIC);
        ws.send(payload);
        send(ws, { version: FORMAT_VERSION, type: "waiting", agents: waiters.size });
      },
      message: receive,
    },
  });
  port = server.port ?? 0;
  return {
    url: `http://127.0.0.1:${port}/?session=${opts.session}`,
    port,
    session: opts.session,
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
