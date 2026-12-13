/**
 * Cut a release: `bun run release <patch | minor | major | x.y.z> [--dry-run]`.
 *
 * Checks the tree is clean, moves the CHANGELOG's `## [Unreleased]` notes under the new version,
 * bumps package.json (the one source of the CLI version), runs typecheck + tests, then commits
 * "Release vX.Y.Z" and makes the annotated tag vX.Y.Z. It never pushes.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function bumpVersion(current: string, how: string): string {
  const cur = SEMVER.exec(current);
  if (!cur) throw new Error(`package.json version ${current} is not x.y.z`);
  const [major, minor, patch] = [Number(cur[1]), Number(cur[2]), Number(cur[3])];
  let next: string;
  if (how === "major") next = `${major + 1}.0.0`;
  else if (how === "minor") next = `${major}.${minor + 1}.0`;
  else if (how === "patch") next = `${major}.${minor}.${patch + 1}`;
  else if (SEMVER.test(how)) next = how;
  else throw new Error(`expected patch, minor, major or x.y.z, got ${how}`);
  const n = SEMVER.exec(next)!;
  const cmp = Number(n[1]) - major || Number(n[2]) - minor || Number(n[3]) - patch;
  if (cmp <= 0) throw new Error(`${next} is not after ${current}`);
  return next;
}

const UNRELEASED = "## [Unreleased]";

/** Moves the Unreleased notes under `## [version] - date` and leaves an empty Unreleased above. */
export function cutChangelog(text: string, version: string, date: string): string {
  const start = text.indexOf(UNRELEASED);
  if (start < 0) throw new Error(`CHANGELOG.md has no "${UNRELEASED}" section`);
  const bodyStart = start + UNRELEASED.length;
  const nextHeading = text.indexOf("\n## ", bodyStart);
  const bodyEnd = nextHeading < 0 ? text.length : nextHeading + 1;
  const body = text.slice(bodyStart, bodyEnd).trim();
  if (!body) throw new Error("the Unreleased section of CHANGELOG.md is empty: write the release notes first");
  const section = `${UNRELEASED}\n\n## [${version}] - ${date}\n\n${body}\n`;
  return text.slice(0, start) + section + (nextHeading < 0 ? "" : "\n" + text.slice(bodyEnd));
}

function sh(cwd: string, ...cmd: string[]): string {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "inherit" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed (exit ${p.exitCode})`);
  return p.stdout.toString();
}

function check(cwd: string, ...cmd: string[]): void {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed (exit ${p.exitCode})`);
}

function main(argv: string[]): number {
  const dryRun = argv.includes("--dry-run");
  const how = argv.filter((a) => a !== "--dry-run");
  if (how.length !== 1) {
    process.stderr.write("usage: bun run release <patch | minor | major | x.y.z> [--dry-run]\n");
    return 2;
  }
  const root = join(import.meta.dir, "..");
  const pkgPath = join(root, "package.json");
  const changelogPath = join(root, "CHANGELOG.md");

  if (sh(root, "git", "status", "--porcelain").trim()) throw new Error("the working tree is not clean");
  const pkgText = readFileSync(pkgPath, "utf8");
  const current = (JSON.parse(pkgText) as { version: string }).version;
  const next = bumpVersion(current, how[0]!);
  const tag = `v${next}`;
  if (sh(root, "git", "tag", "--list", tag).trim()) throw new Error(`tag ${tag} already exists`);
  const date = new Date().toISOString().slice(0, 10);
  const changelog = cutChangelog(readFileSync(changelogPath, "utf8"), next, date);

  process.stderr.write(`release ${current} → ${next} (${tag})\n`);
  if (dryRun) {
    process.stderr.write("dry run: nothing written\n");
    return 0;
  }

  writeFileSync(pkgPath, pkgText.replace(`"version": "${current}"`, `"version": "${next}"`));
  writeFileSync(changelogPath, changelog);
  try {
    check(root, "bun", "run", "typecheck");
    check(root, "bun", "test");
  } catch (e) {
    sh(root, "git", "checkout", "--", "package.json", "CHANGELOG.md");
    throw e;
  }
  sh(root, "git", "add", "package.json", "CHANGELOG.md");
  sh(root, "git", "commit", "-q", "-m", `Release ${tag}`);
  sh(root, "git", "tag", "-a", tag, "-m", tag);
  process.stderr.write(`committed and tagged ${tag}. Push with: git push --follow-tags\n`);
  return 0;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    process.stderr.write(`release: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
