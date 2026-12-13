import { afterEach, expect, test } from "bun:test";
import { cssVariables, DEFAULT_PALETTE, PALETTES, paletteById, THEME, tokenColor, usePalette } from "../../src/render/theme.ts";

afterEach(() => usePalette(DEFAULT_PALETTE));

test("palettes have unique ids and only #rrggbb colours", () => {
  expect(new Set(PALETTES.map((p) => p.id)).size).toBe(PALETTES.length);
  for (const p of PALETTES) {
    const { id: _id, label: _label, scheme: _scheme, ...colors } = p;
    for (const [k, v] of Object.entries(colors)) expect(`${p.id}.${k}=${v}`).toMatch(/=#[0-9a-f]{6}$/);
  }
});

test("Tokyo Night is the default", () => {
  expect(DEFAULT_PALETTE.id).toBe("tokyo-night");
  expect(paletteById("tokyo-night-storm")?.label).toBe("Tokyo Night Storm");
  expect(paletteById("nope")).toBeUndefined();
  expect(paletteById(null)).toBeUndefined();
});

test("usePalette switches what the renderers draw with", () => {
  const day = paletteById("tokyo-night-day")!;
  usePalette(day);
  expect(THEME.panel).toBe(day.panel);
  expect(tokenColor("keyword")).toBe(day.keyword);
  expect(THEME.lineHeight).toBe(20);
});

test("cssVariables names every colour in kebab case", () => {
  const vars = cssVariables(DEFAULT_PALETTE);
  expect(vars["--on-accent"]).toBe(DEFAULT_PALETTE.onAccent);
  expect(vars["--sky"]).toBe(DEFAULT_PALETTE.sky);
  expect(Object.keys(vars)).not.toContain("--id");
});
