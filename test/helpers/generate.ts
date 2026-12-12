/** Deterministic pseudo-random numbers (LCG), so generated tests are reproducible. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

function fn(k: number, helper: string, bias = 0): string[] {
  return [
    `export function fn${k}(input: number[]): number {`,
    `  let acc${k} = ${k + bias};`,
    `  for (const v of input) acc${k} += v * ${k % 7};`,
    `  if (acc${k} > LIMIT) {`,
    `    log("fn${k}", acc${k});`,
    `  }`,
    `  return ${helper}(acc${k}, ${k});`,
    `}`,
    ``,
  ];
}

/**
 * A ~5,000-line TypeScript file and a realistic rewrite of it: an identifier renamed at every
 * site, a few functions moved, some deleted, some inserted, and scattered one-line edits.
 */
export function largePair(): { before: string; after: string } {
  const n = 556;
  const before: string[] = [];
  for (let k = 0; k < n; k++) before.push(...fn(k, "helper"));

  const order = Array.from({ length: n }, (_, k) => k);
  const r = rng(42);
  for (let m = 0; m < 10; m++) {
    const from = Math.floor(r() * order.length);
    const [k] = order.splice(from, 1);
    order.splice(Math.floor(r() * order.length), 0, k!);
  }
  const deleted = new Set<number>();
  while (deleted.size < 20) deleted.add(Math.floor(r() * n));
  const after: string[] = [];
  for (const k of order) {
    if (deleted.has(k)) continue;
    after.push(...fn(k, "combine", k % 50 === 0 ? 1 : 0));
    if (k % 28 === 0) after.push(...fn(1000 + k, "combine"));
  }
  return { before: before.join("\n") + "\n", after: after.join("\n") + "\n" };
}

/** Applies a few random line-level mutations: the kind of edits an agent makes. */
export function mutate(text: string, seed: number): string {
  const r = rng(seed);
  const lines = text.split("\n");
  const pick = () => Math.floor(r() * Math.max(1, lines.length));
  const pool = ["", "}", "  return value;", "const x = compute(a, b);", "\tif (ready) {", "// note", "  foo(bar, baz);"];
  const steps = 1 + Math.floor(r() * 5);
  for (let s = 0; s < steps; s++) {
    const i = pick();
    switch (Math.floor(r() * 8)) {
      case 0:
        lines.splice(i, 1);
        break;
      case 1:
        lines.splice(i, 0, pool[Math.floor(r() * pool.length)]!);
        break;
      case 2:
        if (lines[i] !== undefined) lines.splice(i, 0, lines[i]!);
        break;
      case 3: {
        const len = 1 + Math.floor(r() * 6);
        const block = lines.splice(i, len);
        lines.splice(pick(), 0, ...block);
        break;
      }
      case 4:
        if (lines[i] !== undefined) lines[i] = lines[i]!.replace(/[A-Za-z_]\w*/, "renamed");
        break;
      case 5:
        if (lines[i] !== undefined) lines[i] = "    " + lines[i];
        break;
      case 6: {
        const l = lines[i];
        const sp = l?.indexOf(" ", 4) ?? -1;
        if (l !== undefined && sp > 0) lines.splice(i, 1, l.slice(0, sp), "    " + l.slice(sp + 1));
        break;
      }
      case 7:
        if (lines[i] !== undefined && lines[i + 1] !== undefined) lines.splice(i, 2, lines[i]! + " " + lines[i + 1]!.trim());
        break;
    }
  }
  return lines.join("\n");
}
