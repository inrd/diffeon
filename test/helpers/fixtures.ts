import { readdirSync } from "node:fs";
import { join } from "node:path";

export const FIXTURES = join(import.meta.dir, "..", "fixtures");

export interface Fixture {
  name: string;
  dir: string;
  /** File name of the before side; its extension picks the language. */
  path: string;
  before: string;
  after: string;
}

export async function loadFixtures(): Promise<Fixture[]> {
  const out: Fixture[] = [];
  for (const name of readdirSync(FIXTURES).sort()) {
    const dir = join(FIXTURES, name);
    const files = readdirSync(dir);
    const b = files.find((f) => f.startsWith("before."));
    const a = files.find((f) => f.startsWith("after."));
    if (!b || !a) continue;
    out.push({ name, dir, path: b, before: await Bun.file(join(dir, b)).text(), after: await Bun.file(join(dir, a)).text() });
  }
  return out;
}
