import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bumpVersion, cutChangelog } from "../../scripts/release.ts";
import { FORMAT_VERSION } from "../../src/types/version.ts";

const ROOT = join(import.meta.dir, "..", "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };

test("--version prints the package.json version and the format version", () => {
  const p = Bun.spawnSync(["bun", "run", join(ROOT, "src", "cli", "main.ts"), "--version"]);
  expect(p.exitCode).toBe(0);
  expect(JSON.parse(p.stdout.toString())).toEqual({ version: FORMAT_VERSION, diffeon: pkg.version });
});

test.skipIf(pkg.version === "0.0.0")("the changelog has a section for the current version", () => {
  const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  expect(changelog).toContain(`## [${pkg.version}]`);
});

test("bumpVersion", () => {
  expect(bumpVersion("0.1.0", "patch")).toBe("0.1.1");
  expect(bumpVersion("0.1.3", "minor")).toBe("0.2.0");
  expect(bumpVersion("0.9.3", "major")).toBe("1.0.0");
  expect(bumpVersion("0.1.0", "0.3.0")).toBe("0.3.0");
  expect(() => bumpVersion("0.2.0", "0.1.0")).toThrow();
  expect(() => bumpVersion("0.1.0", "next")).toThrow();
});

test("cutChangelog turns Unreleased into the new version and opens a fresh one", () => {
  const before = "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A thing.\n\n## [0.1.0] - 2026-12-13\n\n- First.\n";
  const after = cutChangelog(before, "0.2.0", "2026-12-20");
  expect(after).toBe(
    "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-12-20\n\n### Added\n\n- A thing.\n\n## [0.1.0] - 2026-12-13\n\n- First.\n",
  );
  expect(() => cutChangelog("# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - x\n", "0.2.0", "d")).toThrow(/empty/);
  expect(() => cutChangelog("# Changelog\n", "0.2.0", "d")).toThrow(/Unreleased/);
});
