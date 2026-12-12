import type { TokenKind } from "../engine/index.ts";

/** Colours and metrics shared by the canvas renderers. Matches the POC palette. */
export const THEME = {
  bg: "#0a2540",
  panel: "#0e2f52",
  line: "#1b4470",
  ink: "#f3f8fd",
  dim: "#9db6cf",
  sky: "#8fd3ff",
  pink: "#ff5c8a",
  mint: "#5ee6a8",
  vio: "#c3a6ff",
  number: "#ffd1dc",
  string: "#ffd59e",
  comment: "#7f9bb8",
  font: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, "JetBrains Mono", Consolas, monospace',
  fontSize: 13,
  lineHeight: 20,
  /** Space above the first line and below the last one. */
  padY: 12,
  /** Space between the gutter and the code. */
  padX: 16,
} as const;

export const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

export function tokenColor(kind: TokenKind): string {
  switch (kind) {
    case "keyword":
      return THEME.sky;
    case "number":
      return THEME.number;
    case "string":
      return THEME.string;
    case "comment":
      return THEME.comment;
    case "punct":
      return THEME.dim;
    case "identifier":
      return THEME.ink;
  }
}
