// Copies the compiled binary (from `bun run build`) into a directory on the PATH.
// Usage: bun run install-bin [<dir>]   (default: $DIFFEON_INSTALL_DIR, else ~/.local/bin)
import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const exe = process.platform === "win32" ? "diffeon.exe" : "diffeon";
const src = join(import.meta.dir, "..", "dist", exe);
if (!existsSync(src)) {
  process.stderr.write(`install-bin: ${src} not found; run \`bun run build\` first\n`);
  process.exit(1);
}

const dir = resolve(process.argv[2] ?? process.env.DIFFEON_INSTALL_DIR ?? join(homedir(), ".local", "bin"));
mkdirSync(dir, { recursive: true });
const dest = join(dir, exe);
copyFileSync(src, dest);
if (process.platform !== "win32") chmodSync(dest, 0o755);
process.stderr.write(`install-bin: installed ${dest}\n`);

const onPath = (process.env.PATH ?? "").split(delimiter).some((p) => p && resolve(p) === dir);
if (!onPath) process.stderr.write(`install-bin: warning: ${dir} is not on your PATH\n`);
