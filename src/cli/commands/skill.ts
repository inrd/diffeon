import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FORMAT_VERSION } from "../../types/version.ts";
import { parseArgs, UsageError } from "../args.ts";
import { ExitCode } from "../exit-codes.ts";
import { fail, log, printJson } from "../io.ts";
import SKILL from "../skill/SKILL.md" with { type: "text" };

export const SKILL_NAME = "diffeon-review";

/**
 * The coding agents the skill can be installed for, as solilog does it (`solilog skill`): where
 * each keeps its configuration (the agent counts as present when that folder exists) and the
 * skills folder it loads. Codex, Cursor, OpenCode and pi share `~/.agents/skills`.
 */
export const AGENTS = ["antigravity", "claude", "codex", "cursor", "opencode", "pi"] as const;
export type Agent = (typeof AGENTS)[number];

function agentDirs(agent: Agent, home: string, env: Record<string, string | undefined>): { config: string; skills: string } {
  const shared = join(home, ".agents", "skills");
  switch (agent) {
    case "antigravity":
      return { config: join(home, ".gemini", "antigravity"), skills: join(home, ".gemini", "config", "skills") };
    case "claude":
      return { config: join(home, ".claude"), skills: join(home, ".claude", "skills") };
    case "codex":
      return { config: join(home, ".codex"), skills: shared };
    case "cursor":
      return { config: join(home, ".cursor"), skills: shared };
    case "opencode":
      return { config: join(home, ".config", "opencode"), skills: shared };
    case "pi":
      return { config: env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), skills: shared };
  }
}

export const SKILL_HELP = `usage: diffeon skill show                          print the ${SKILL_NAME} agent skill (markdown)
       diffeon skill install [--agent <a>]...      install or update it
       diffeon skill status [--agent <a>]...       where it is installed, and whether it is current
       diffeon skill uninstall [--agent <a>]...    remove it
  agents: ${AGENTS.join(", ")} (Codex, Cursor, OpenCode and pi share ~/.agents/skills).
  Without --agent: install for every agent whose configuration folder exists; status and uninstall
  cover every agent. Files diffeon did not write are never overwritten or removed.`;

/** One skills folder the skill goes to, and the agents that load it. */
export interface SkillTarget {
  agents: Agent[];
  /** The SKILL.md file. */
  path: string;
}

/** What is at a target: nothing, this skill, an older one diffeon wrote, or someone else's file. */
export type SkillState = "missing" | "current" | "outdated" | "foreign";

/** What `diffeon skill install | status | uninstall` print on stdout. */
export interface SkillResult {
  version: typeof FORMAT_VERSION;
  targets: Array<SkillTarget & { state: SkillState; action?: "installed" | "updated" | "unchanged" | "removed" | "none" }>;
}

/** A skill file diffeon wrote (and may replace or remove): its front matter says so. */
const MANAGED = /^metadata:\n(?:[ \t]+.*\n)*?[ \t]+managed-by: diffeon$/m;

/** The targets for `agents`, one per skills folder, in AGENTS order. */
export function skillTargets(agents: readonly Agent[], home: string, env: Record<string, string | undefined>): SkillTarget[] {
  const out: SkillTarget[] = [];
  for (const a of AGENTS) {
    if (!agents.includes(a)) continue;
    const path = join(agentDirs(a, home, env).skills, SKILL_NAME, "SKILL.md");
    const t = out.find((x) => x.path === path);
    if (t) t.agents.push(a);
    else out.push({ agents: [a], path });
  }
  return out;
}

/** The agents whose configuration folder exists. */
export function presentAgents(home: string, env: Record<string, string | undefined>): Agent[] {
  return AGENTS.filter((a) => existsSync(agentDirs(a, home, env).config));
}

export function skillState(path: string): SkillState {
  if (!existsSync(path)) return "missing";
  const text = readFileSync(path, "utf8");
  if (text === SKILL) return "current";
  return MANAGED.test(text) ? "outdated" : "foreign";
}

/**
 * `diffeon skill`: the agent skill that tells agents how to present a change with diffeon and write
 * a good tour, installed where coding agents load skills from. `show` prints it (markdown, the one
 * exception to JSON on stdout, so it can be piped into a file); `install`, `status` and `uninstall`
 * print JSON. `install` writes nothing if any target holds a file diffeon did not write.
 */
export function skillCommand(argv: string[], home = homedir(), env: Record<string, string | undefined> = process.env): number {
  let sub: string;
  let chosen: Agent[] | null;
  try {
    const args = parseArgs(argv, { flags: ["json"], lists: ["agent"] });
    const [s, ...extra] = [...args.positionals, ...args.rest];
    if (s === undefined) throw new UsageError("a subcommand is needed");
    if (!["show", "install", "status", "uninstall"].includes(s)) throw new UsageError(`unknown subcommand '${s}'`);
    if (extra.length) throw new UsageError(`unexpected argument '${extra[0]}'`);
    sub = s;
    const names = args.lists.get("agent");
    if (names && sub === "show") throw new UsageError("--agent does not go with show");
    for (const n of names ?? []) if (!AGENTS.includes(n as Agent)) throw new UsageError(`unknown agent '${n}' (one of ${AGENTS.join(", ")})`);
    chosen = names ? [...new Set(names as Agent[])] : null;
  } catch (e) {
    if (e instanceof UsageError) {
      fail("usage", `${e.message}\n${SKILL_HELP}`, argv[0] !== "show");
      return ExitCode.Usage;
    }
    throw e;
  }

  if (sub === "show") {
    process.stdout.write(SKILL);
    return ExitCode.Ok;
  }
  const agents = chosen ?? (sub === "install" ? presentAgents(home, env) : [...AGENTS]);
  if (!agents.length) {
    fail("usage", `no coding agent found (none of their configuration folders exists); name one with --agent\n${SKILL_HELP}`, true);
    return ExitCode.Usage;
  }
  const targets = skillTargets(agents, home, env).map((t) => ({ ...t, state: skillState(t.path) }));
  const result: SkillResult = { version: FORMAT_VERSION, targets: [] };

  if (sub === "status") {
    result.targets = targets;
  } else if (sub === "install") {
    const foreign = targets.filter((t) => t.state === "foreign");
    if (foreign.length) {
      fail("skill_conflict", `not installed anywhere: ${foreign.map((t) => t.path).join(", ")} ${foreign.length > 1 ? "were" : "was"} not written by diffeon`, true);
      return ExitCode.Usage;
    }
    for (const t of targets) {
      const action = t.state === "current" ? "unchanged" : t.state === "outdated" ? "updated" : "installed";
      if (action !== "unchanged") {
        mkdirSync(join(t.path, ".."), { recursive: true });
        writeFileSync(t.path, SKILL);
      }
      result.targets.push({ ...t, state: "current", action });
      log(`${t.path} (${t.agents.join(", ")}): ${action}`);
    }
  } else {
    for (const t of targets) {
      if (t.state === "current" || t.state === "outdated") {
        rmSync(t.path);
        // The skill's own folder goes too, unless something else was put in it.
        const dir = join(t.path, "..");
        if (!readdirSync(dir).length) rmdirSync(dir);
        result.targets.push({ ...t, state: "missing", action: "removed" });
        log(`${t.path}: removed`);
      } else {
        result.targets.push({ ...t, action: "none" });
        if (t.state === "foreign") log(`${t.path}: left alone, diffeon did not write it`);
      }
    }
  }
  printJson(result);
  return ExitCode.Ok;
}
