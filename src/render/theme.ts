import type { TokenKind } from "../engine/index.ts";

/**
 * A colour theme. The canvas renderers read the active one through `THEME`; the UI copies it into
 * CSS variables (`--bg`, `--sky`, …) so panels and code always match.
 *
 * The UI colours carry meaning across the app: `sky` = moves, focus and primary actions, `pink` =
 * deletions and problems, `mint` = insertions and agent notes, `vio` = renames. The syntax colours
 * are separate so a theme can colour code its own way without blurring those meanings.
 */
export interface Palette {
  id: string;
  label: string;
  scheme: "dark" | "light";
  /** Sidebar and page. */
  bg: string;
  /** Code area, cards, pressed tabs. */
  panel: string;
  /** Borders, fold rows, badges. */
  line: string;
  ink: string;
  dim: string;
  sky: string;
  pink: string;
  mint: string;
  vio: string;
  /** Text on a `sky` or `pink` fill. */
  onAccent: string;
  keyword: string;
  number: string;
  string: string;
  comment: string;
  punct: string;
}

/**
 * Tokyo Night by enkia (github.com/tokyo-night, MIT). Colour values from folke/tokyonight.nvim;
 * `dim` from enkia's VS Code theme. Credited in the README.
 */
const tokyoNight = (id: string, label: string, bg: string, panel: string): Palette => ({
  id,
  label,
  scheme: "dark",
  bg,
  panel,
  line: "#3b4261",
  ink: "#c0caf5",
  dim: "#9aa5ce",
  sky: "#7aa2f7",
  pink: "#f7768e",
  mint: "#73daca",
  // Keywords take Tokyo Night's magenta, so renames use its yellow to stay distinct.
  vio: "#e0af68",
  onAccent: bg,
  keyword: "#bb9af7",
  number: "#ff9e64",
  string: "#9ece6a",
  comment: "#565f89",
  punct: "#89ddff",
});

export const PALETTES: readonly Palette[] = [
  tokyoNight("tokyo-night", "Tokyo Night", "#16161e", "#1a1b26"),
  tokyoNight("tokyo-night-storm", "Tokyo Night Storm", "#1f2335", "#24283b"),
  {
    id: "tokyo-night-day",
    label: "Tokyo Night Day",
    scheme: "light",
    bg: "#d0d5e3",
    panel: "#e1e2e7",
    line: "#a8aecb",
    ink: "#3760bf",
    dim: "#6172b0",
    sky: "#2e7de9",
    pink: "#f52a65",
    mint: "#387068",
    vio: "#8c6c3e",
    onAccent: "#ffffff",
    keyword: "#9854f1",
    number: "#b15c00",
    string: "#587539",
    comment: "#848cb5",
    punct: "#006a83",
  },
  // One Dark and One Light, from navarasu/onedark.nvim (MIT), mapped like Tokyo Night: inserts
  // in cyan (strings are green), renames in yellow (keywords are purple).
  {
    id: "one-dark",
    label: "One Dark",
    scheme: "dark",
    bg: "#21252b",
    panel: "#282c34",
    line: "#3b3f4c",
    ink: "#abb2bf",
    dim: "#848b98",
    sky: "#61afef",
    pink: "#e86671",
    mint: "#56b6c2",
    vio: "#e5c07b",
    onAccent: "#21252b",
    keyword: "#c678dd",
    number: "#d19a66",
    string: "#98c379",
    comment: "#5c6370",
    punct: "#848b98",
  },
  {
    id: "one-light",
    label: "One Light",
    scheme: "light",
    bg: "#f0f0f0",
    panel: "#fafafa",
    line: "#c9c9c9",
    ink: "#383a42",
    // onedark.nvim's light_grey is too faint for labels (3.3:1); Atom One Light's secondary text.
    dim: "#696c77",
    sky: "#4078f2",
    pink: "#e45649",
    mint: "#0184bc",
    vio: "#986801",
    onAccent: "#ffffff",
    keyword: "#a626a4",
    number: "#c18401",
    string: "#50a14f",
    comment: "#a0a1a7",
    punct: "#696c77",
  },
];

export const DEFAULT_PALETTE = PALETTES[0]!;

export const paletteById = (id: string | null | undefined): Palette | undefined => PALETTES.find((p) => p.id === id);

/**
 * Colours of the active palette and the metrics shared by the canvas renderers. The colours change
 * in place with `usePalette`; renderers read them at draw time.
 */
export const THEME = {
  ...colorsOf(DEFAULT_PALETTE),
  font: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, "JetBrains Mono", Consolas, monospace',
  fontSize: 13,
  lineHeight: 20,
  /** Space above the first line and below the last one. */
  padY: 12,
  /** Space between the gutter and the code. */
  padX: 16,
};

function colorsOf(p: Palette): Omit<Palette, "id" | "label" | "scheme"> {
  const { id: _id, label: _label, scheme: _scheme, ...colors } = p;
  return colors;
}

/** Make `p` the palette the renderers draw with. */
export function usePalette(p: Palette): void {
  Object.assign(THEME, colorsOf(p));
}

/** The CSS custom properties for `p`, `--on-accent` for `onAccent` and so on. */
export function cssVariables(p: Palette): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(colorsOf(p))) vars[`--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`] = v;
  return vars;
}

export const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

export function tokenColor(kind: TokenKind): string {
  switch (kind) {
    case "keyword":
      return THEME.keyword;
    case "number":
      return THEME.number;
    case "string":
      return THEME.string;
    case "comment":
      return THEME.comment;
    case "punct":
      return THEME.punct;
    case "identifier":
      return THEME.ink;
  }
}
