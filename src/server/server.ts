import type { Server } from "bun";
import page from "../ui/index.html";
import type { ServerMessage } from "../types/session.ts";

export interface ServerOptions {
  session: string;
  message: ServerMessage;
  /** 0 picks a free port. */
  port?: number;
  hostname?: string;
}

export interface ReviewServer {
  url: string;
  port: number;
  session: string;
  stop(): Promise<void>;
}

interface SocketData {
  session: string;
}

/**
 * Serves the bundled UI and pushes the changeset over a WebSocket. Binds to loopback only. The
 * socket needs the session id, and is refused to other origins and to unexpected Host headers
 * (DNS rebinding), so other web pages can't read the code under review.
 */
export function startServer(opts: ServerOptions): ReviewServer {
  const hostname = opts.hostname ?? "127.0.0.1";
  const payload = JSON.stringify(opts.message);
  let port = 0;
  const allowedHost = (host: string | null) => host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;

  const server: Server<SocketData> = Bun.serve<SocketData, "/">({
    hostname,
    port: opts.port ?? 0,
    development: false,
    // Never share a port with another diffeon (or anything else): a busy --port is an error.
    reusePort: false,
    routes: { "/": page },
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname !== "/ws") return new Response("not found", { status: 404 });
      const host = req.headers.get("host");
      const origin = req.headers.get("origin");
      if (!allowedHost(host) || (origin !== null && origin !== `http://${host}`)) return new Response("forbidden", { status: 403 });
      if (url.searchParams.get("session") !== opts.session) return new Response("unknown session", { status: 404 });
      if (srv.upgrade(req, { data: { session: opts.session } })) return undefined;
      return new Response("expected a WebSocket upgrade", { status: 426 });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(ws) {
        ws.send(payload);
      },
      message() {
        // Browser → server messages arrive in milestone 3 (comments, "Send to agent").
      },
    },
  });
  port = server.port ?? 0;
  return {
    url: `http://127.0.0.1:${port}/?session=${opts.session}`,
    port,
    session: opts.session,
    stop: () => server.stop(true),
  };
}
