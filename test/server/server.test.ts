import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { diffFile } from "../../src/engine/index.ts";
import { startServer, type ReviewServer } from "../../src/server/server.ts";
import { newSessionId } from "../../src/server/sessions.ts";
import { SESSION_ID, type ChangesetMessage } from "../../src/types/session.ts";

const before = "const a = 1;\nconst b = 2;\n";
const after = "const b = 2;\nconst a = 1;\n";
const session = newSessionId();
const message: ChangesetMessage = {
  version: 1,
  type: "changeset",
  session,
  source: { before: "HEAD", after: "worktree" },
  files: [{ ops: { path: "x.ts", status: "modified", ...diffFile(before, after, { path: "x.ts" }) }, before, after }],
};

let server: ReviewServer;
beforeAll(() => {
  server = startServer({ session, message, port: 0 });
});
afterAll(() => server.stop());

/** Opens the session socket and resolves with the first message, or rejects if it is refused. */
function firstMessage(url: string, headers?: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    // Bun's WebSocket accepts extra headers; browsers don't, which is fine for these checks.
    const ws = new WebSocket(url, headers ? ({ headers } as unknown as string[]) : undefined);
    ws.onmessage = (e) => {
      resolve(String(e.data));
      ws.close();
    };
    ws.onerror = () => reject(new Error("refused"));
  });
}

describe("server", () => {
  test("session ids are 16 hex characters", () => {
    expect(session).toMatch(SESSION_ID);
    expect(newSessionId()).not.toBe(session);
  });

  test("listens on a free loopback port and serves the UI", async () => {
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/?session=${session}`);
    const res = await fetch(server.url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>diffeon</title>");
    const script = html.match(/<script[^>]+src="([^"]+)"/)?.[1];
    expect(script).toBeDefined();
    const js = await fetch(new URL(script!, server.url));
    expect(js.status).toBe(200);
    expect(await js.text()).toContain("/ws?session=");
  });

  test("sends the changeset (texts + ops) over the WebSocket", async () => {
    const raw = await firstMessage(`ws://127.0.0.1:${server.port}/ws?session=${session}`);
    expect(JSON.parse(raw)).toEqual(JSON.parse(JSON.stringify(message)));
  });

  test("refuses a wrong session, a foreign origin and a foreign Host", async () => {
    const base = `ws://127.0.0.1:${server.port}/ws`;
    await expect(firstMessage(`${base}?session=0000000000000000`)).rejects.toThrow("refused");
    await expect(firstMessage(`${base}?session=${session}`, { Origin: "http://evil.example" })).rejects.toThrow("refused");
    const res = await fetch(`http://127.0.0.1:${server.port}/ws?session=${session}`, { headers: { Host: "evil.example" } });
    expect(res.status).toBe(403);
    expect(await firstMessage(`${base}?session=${session}`, { Origin: `http://127.0.0.1:${server.port}` })).toContain('"changeset"');
  });

  test("unknown paths are 404", async () => {
    expect((await fetch(`http://127.0.0.1:${server.port}/nope`)).status).toBe(404);
  });
});
