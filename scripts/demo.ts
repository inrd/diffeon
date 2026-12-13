#!/usr/bin/env bun
/**
 * Records the README demo (docs/demo.gif): a throwaway git repo with a small, made-up change, a
 * notes file with a three-stop tour, diffeon serving it, and headless Chrome stepping the tour.
 *
 * Frames come from the DevTools screencast (each with its own timestamp), so the GIF keeps real
 * timing even when capture stutters. Needs Google Chrome (or CHROME_PATH) and ffmpeg on the PATH.
 *
 *   bun run demo                 # runs diffeon from source
 *   DIFFEON_BIN=<path> bun run demo
 *   bun run demo --out <file.gif> --keep   # keep the frames and temp repo for inspection
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import type { LaunchResult } from "../src/types/session.ts";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const OUT = resolve(outAt >= 0 && args[outAt + 1] ? args[outAt + 1]! : join(ROOT, "docs", "demo.gif"));
const KEEP = args.includes("--keep");

const WIDTH = 1080;
const HEIGHT = 680;
const FPS = 15;

const BEFORE = `export interface Item {
  name: string;
  price: number;
  qty: number;
}

export function total(items: Item[]): number {
  let sum = 0;
  for (const it of items) {
    sum += it.price * it.qty;
  }
  return sum;
}

export function money(cents: number): string {
  return "$" + (cents / 100).toFixed(2);
}

export function receipt(items: Item[]): string {
  const lines = items.map((it) => \`\${it.name} x\${it.qty}\`);
  lines.push("Total: " + money(total(items)));
  return lines.join("\\n");
}
`;

const AFTER = `export function money(cents: number): string {
  return "$" + (cents / 100).toFixed(2);
}

export interface Item {
  name: string;
  price: number;
  qty: number;
}

export function total(items: Item[], discount = 0): number {
  let sum = 0;
  for (const item of items) {
    sum += item.price * item.qty;
  }
  return Math.round(sum * (1 - discount));
}

export function receipt(items: Item[], discount = 0): string {
  const lines = items.map((item) => \`\${item.name} x\${item.qty}\`);
  if (discount) lines.push(\`-\${discount * 100}%\`);
  lines.push("Total: " + money(total(items, discount)));
  return lines.join("\\n");
}
`;

const NOTES = {
  version: 1,
  notes: [
    {
      id: "moved",
      file: "src/cart.ts",
      lines: { start: 1, end: 3 },
      title: "Moved, not rewritten",
      body: "`money` only moved to the top so helpers come first. No change inside.",
      author: "claude",
    },
    {
      id: "rename",
      file: "src/cart.ts",
      lines: { start: 13, end: 14 },
      title: "`it` → `item`",
      body: "One rename across every site, nothing else on these lines.",
      author: "claude",
    },
    {
      id: "discount",
      file: "src/cart.ts",
      lines: { start: 19, end: 22 },
      title: "New: `discount`",
      body: "Optional, defaults to `0`, so existing callers are unchanged.",
      author: "claude",
    },
  ],
  tour: ["moved", "rename", "discount"],
};

function run(cmd: string[], cwd: string): void {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "ignore", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${r.stderr.toString()}`);
}

const work = mkdtempSync(join(tmpdir(), "diffeon-demo-"));
const repo = join(work, "repo");
const frames = join(work, "frames");
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(frames);

run(["git", "init", "-q"], repo);
writeFileSync(join(repo, "src", "cart.ts"), BEFORE);
run(["git", "add", "-A"], repo);
run(["git", "-c", "user.name=demo", "-c", "user.email=demo@example.com", "commit", "-qm", "before"], repo);
writeFileSync(join(repo, "src", "cart.ts"), AFTER);
const notesFile = join(work, "notes.json");
writeFileSync(notesFile, JSON.stringify(NOTES));

const diffeonCmd = process.env.DIFFEON_BIN ? [resolve(process.env.DIFFEON_BIN)] : ["bun", "run", join(ROOT, "src", "cli", "main.ts")];
const server = Bun.spawn([...diffeonCmd, "--no-open", "--notes", notesFile], { cwd: repo, stdout: "pipe", stderr: "inherit" });

let failed = false;
try {
  const reader = server.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("diffeon exited before printing its URL");
    text += new TextDecoder().decode(value);
  }
  const launch = JSON.parse(text.split("\n")[0]!) as LaunchResult;
  console.error(`demo: diffeon at ${launch.url}`);

  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2, colorScheme: "dark" });
  await page.goto(launch.url);
  await page.waitForTimeout(800);

  // Screencast: Chrome sends a frame whenever the page repaints, stamped with when it did.
  const cdp = await page.context().newCDPSession(page);
  const shots: { file: string; at: number }[] = [];
  cdp.on("Page.screencastFrame", (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    const file = join(frames, `${String(shots.length).padStart(5, "0")}.png`);
    writeFileSync(file, Buffer.from(f.data, "base64"));
    shots.push({ file, at: f.metadata.timestamp ?? performance.now() / 1000 });
    void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId });
  });
  await cdp.send("Page.startScreencast", { format: "png", maxWidth: WIDTH * 2, maxHeight: HEIGHT * 2, everyNthFrame: 1 });

  // The page opens on the tour's first stop; replay it, then step through the rest.
  await page.keyboard.press("j");
  await page.keyboard.press("k");
  await page.waitForTimeout(3600);
  for (let i = 1; i < NOTES.tour.length; i++) {
    await page.keyboard.press("n");
    await page.waitForTimeout(3600);
  }
  await cdp.send("Page.stopScreencast");
  await browser.close();
  if (shots.length < 2) throw new Error("no frames captured");

  // Each frame lasts until the next one; the last until the recording ended.
  const tEnd = shots.at(-1)!.at + 1.5;
  const list = shots
    .map((s, i) => `file '${s.file}'\nduration ${((shots[i + 1]?.at ?? tEnd) - s.at).toFixed(4)}`)
    .join("\n");
  const listFile = join(work, "frames.txt");
  writeFileSync(listFile, `${list}\nfile '${shots.at(-1)!.file}'\n`);

  mkdirSync(resolve(OUT, ".."), { recursive: true });
  const filters = `fps=${FPS},scale=${WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`;
  run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-filter_complex", filters, "-loop", "0", OUT], work);
  console.error(`demo: wrote ${OUT} (${shots.length} frames captured)`);
} catch (e) {
  failed = true;
  console.error(`demo: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  server.kill("SIGINT");
  await server.exited;
  if (KEEP) console.error(`demo: kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
