import { expect } from "bun:test";
import { splitText } from "../../src/engine/index.ts";
import type { FrameState } from "../../src/timeline/index.ts";
import { visualColumns } from "../../src/timeline/index.ts";

/** Draws the visible glyphs of a frame as text. Fails on fractional positions or overlaps. */
export function renderText(f: FrameState): string[] {
  const rows: string[][] = [];
  for (const g of f.glyphs) {
    if (g.opacity < 0.5) continue;
    expect(Number.isInteger(g.x) && Number.isInteger(g.y)).toBe(true);
    const row = (rows[g.y] ??= []);
    for (let k = 0; k < g.text.length; k++) {
      const x = g.x + k;
      if (row[x] !== undefined && row[x] !== " ") throw new Error(`glyphs overlap at line ${g.y + 1}, column ${x + 1}`);
      row[x] = g.text[k]!;
    }
  }
  const out: string[] = [];
  for (let y = 0; y < Math.round(f.height); y++) out.push(Array.from(rows[y] ?? [], (c) => c ?? " ").join("").trimEnd());
  if (rows.length > Math.round(f.height)) throw new Error("glyph below the last line");
  return out;
}

/** What the text looks like on screen: tabs expanded, other whitespace as spaces, no trailing blanks. */
export function visibleLines(text: string, tabSize: number): string[] {
  return splitText(text).lines.map((line) => {
    const cols = visualColumns(line, tabSize);
    const row: string[] = [];
    for (let i = 0; i < line.length; i++) row[cols[i]!] = /\s/.test(line[i]!) ? " " : line[i]!;
    return Array.from(row, (c) => c ?? " ").join("").trimEnd();
  });
}
