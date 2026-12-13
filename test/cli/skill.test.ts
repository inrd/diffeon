import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillTargets } from "../../src/cli/commands/skill.ts";
import { ExitCode } from "../../src/cli/exit-codes.ts";

const MAIN = join(import.meta.dir, "..", "..", "src", "cli", "main.ts");
const SKILL = readFileSync(join(import.meta.dir, "..", "..", "src", "cli", "skill", "SKILL.md"), "utf8");
let homes: string[] = [];
afterEach(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
  homes = [];
});

/** A fresh home with the given agent configuration folders. */
function home(...configs: string[]): string {
  const h = mkdtempSync(join(tmpdir(), "diffeon-skill-"));
  homes.push(h);
  for (const c of configs) mkdirSync(join(h, c), { recursive: true });
  return h;
}

function run(h: string, ...args: string[]) {
  const env = { ...process.env, HOME: h, PI_CODING_AGENT_DIR: "" };
  const p = Bun.spawnSync(["bun", "run", MAIN, "skill", ...args], { cwd: h, env, stdout: "pipe", stderr: "pipe" });
  const out = p.stdout.toString();
  return { code: p.exitCode, out, json: out.startsWith("{") ? (JSON.parse(out) as Record<string, unknown> & { targets: Array<Record<string, unknown>> }) : null };
}

const claude = (h: string) => join(h, ".claude", "skills", "diffeon-review", "SKILL.md");
const shared = (h: string) => join(h, ".agents", "skills", "diffeon-review", "SKILL.md");
const antigravity = (h: string) => join(h, ".gemini", "config", "skills", "diffeon-review", "SKILL.md");

describe("diffeon skill (SOL-214)", () => {
  test("the skill is valid agent-skill markdown that diffeon marks as its own", () => {
    expect(SKILL).toStartWith("---\nname: diffeon-review\ndescription: >-\n");
    expect(SKILL).toMatch(/^metadata:\n {2}managed-by: diffeon\n---\n/m);
  });

  test("show prints the skill as is", () => {
    const r = run(home(), "show");
    expect(r.code).toBe(ExitCode.Ok);
    expect(r.out).toBe(SKILL);
  });

  test("the folders are solilog's: Codex, Cursor, OpenCode and pi share ~/.agents/skills", () => {
    expect(skillTargets(["antigravity", "claude", "codex", "cursor", "opencode", "pi"], "/h", {})).toEqual([
      { agents: ["antigravity"], path: "/h/.gemini/config/skills/diffeon-review/SKILL.md" },
      { agents: ["claude"], path: "/h/.claude/skills/diffeon-review/SKILL.md" },
      { agents: ["codex", "cursor", "opencode", "pi"], path: "/h/.agents/skills/diffeon-review/SKILL.md" },
    ]);
  });

  test("install goes to every agent whose configuration folder exists, then reports it unchanged", () => {
    const h = home(".claude", ".codex", ".config/opencode", ".gemini/antigravity");
    const first = run(h, "install");
    expect(first.code).toBe(ExitCode.Ok);
    expect(first.json!.targets).toEqual([
      { agents: ["antigravity"], path: antigravity(h), state: "current", action: "installed" },
      { agents: ["claude"], path: claude(h), state: "current", action: "installed" },
      { agents: ["codex", "opencode"], path: shared(h), state: "current", action: "installed" },
    ]);
    for (const p of [claude(h), shared(h), antigravity(h)]) expect(readFileSync(p, "utf8")).toBe(SKILL);
    expect(run(h, "install").json!.targets.map((t) => t.action)).toEqual(["unchanged", "unchanged", "unchanged"]);
  });

  test("--agent picks agents, even ones not set up; with none found, install says to name one", () => {
    const h = home();
    expect(run(h, "install").code).toBe(ExitCode.Usage);
    const r = run(h, "install", "--agent", "cursor", "--agent", "pi");
    expect(r.json!.targets).toEqual([{ agents: ["cursor", "pi"], path: shared(h), state: "current", action: "installed" }]);
    expect(existsSync(claude(h))).toBe(false);
  });

  test("install updates what diffeon wrote, and writes nothing anywhere if a target holds someone else's file", () => {
    const h = home(".claude", ".codex");
    mkdirSync(join(claude(h), ".."), { recursive: true });
    writeFileSync(claude(h), SKILL.replace("# Presenting", "# Older\n\n# Presenting"));
    expect(run(h, "status").json!.targets.find((t) => t.path === claude(h))!.state).toBe("outdated");
    expect(run(h, "install").json!.targets.map((t) => t.action)).toEqual(["updated", "installed"]);

    writeFileSync(claude(h), "---\nname: diffeon-review\n---\nmine\n");
    rmSync(shared(h));
    const refused = run(h, "install");
    expect(refused.code).toBe(ExitCode.Usage);
    expect((refused.json as unknown as { error: { code: string } }).error.code).toBe("skill_conflict");
    expect(readFileSync(claude(h), "utf8")).toContain("mine");
    expect(existsSync(shared(h))).toBe(false);
  });

  test("status covers every agent; uninstall removes what diffeon wrote and leaves the rest", () => {
    const h = home(".claude");
    run(h, "install", "--agent", "claude", "--agent", "codex");
    mkdirSync(join(antigravity(h), ".."), { recursive: true });
    writeFileSync(antigravity(h), "mine\n");
    expect(run(h, "status").json!.targets.map((t) => t.state)).toEqual(["foreign", "current", "current"]);
    const r = run(h, "uninstall");
    expect(r.json!.targets.map((t) => t.action)).toEqual(["none", "removed", "removed"]);
    expect(existsSync(join(claude(h), ".."))).toBe(false);
    expect(readFileSync(antigravity(h), "utf8")).toBe("mine\n");
  });

  test("exit 2 for bad arguments", () => {
    const h = home(".claude");
    for (const args of [[], ["nope"], ["install", "extra"], ["install", "--agent", "vim"], ["show", "--agent", "claude"], ["install", "--force"]])
      expect(run(h, ...args).code).toBe(ExitCode.Usage);
  });
});
