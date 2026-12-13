export class UsageError extends Error {}

export interface ArgSpec {
  /** Boolean flags, without the leading dashes. */
  flags?: readonly string[];
  /** Options that take a value (`--port 8080` or `--port=8080`). */
  options?: readonly string[];
  /** Options that take a value and may be given more than once (`--agent a --agent b`). */
  lists?: readonly string[];
}

export interface ParsedArgs {
  positionals: string[];
  flags: Set<string>;
  options: Map<string, string>;
  /** Values of the `lists` options, in the order given. */
  lists: Map<string, string[]>;
  /** Everything after a bare `--`. */
  rest: string[];
}

/** Minimal, strict argument parser: unknown flags are usage errors, never silently ignored. */
export function parseArgs(argv: string[], spec: ArgSpec): ParsedArgs {
  const flags = new Set(spec.flags ?? []);
  const options = new Set(spec.options ?? []);
  const lists = new Set(spec.lists ?? []);
  const out: ParsedArgs = { positionals: [], flags: new Set(), options: new Map(), lists: new Map(), rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (!a.startsWith("--") || a === "-") {
      out.positionals.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if (flags.has(name)) {
      if (eq >= 0) throw new UsageError(`--${name} takes no value`);
      out.flags.add(name);
    } else if (options.has(name) || lists.has(name)) {
      const value = eq >= 0 ? a.slice(eq + 1) : argv[++i];
      if (value === undefined) throw new UsageError(`--${name} needs a value`);
      if (lists.has(name)) out.lists.set(name, [...(out.lists.get(name) ?? []), value]);
      else out.options.set(name, value);
    } else {
      throw new UsageError(`unknown option --${name}`);
    }
  }
  return out;
}
