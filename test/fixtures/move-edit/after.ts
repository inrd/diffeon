import { readFile } from "node:fs/promises";

export async function load(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8");
  return parse(text);
}

export function count(items: string[]): number {
  let n = 0;
  for (const item of items) n += item.length;
  return n;
}

export function parse(text: string): string[] {
  const lines = text.split("\n");
  return lines.map((l) => l.trim()).filter((l) => l.length > 0);
}
