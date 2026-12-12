import { travelProgress, type FrameState } from "../timeline/index.ts";
import { codeFont, type Surface } from "./canvas.ts";
import { rgba, THEME, tokenColor } from "./theme.ts";

export interface MorphView {
  /** Scroll offset of the viewport, CSS pixels. */
  scrollX: number;
  scrollY: number;
  /** 1-based line number shown on each row of each side; 0 for a fold row. */
  numbers: { before: number[]; after: number[] };
}

const maxLine = (v: MorphView) => Math.max(1, ...v.numbers.before.slice(-1), ...v.numbers.after.slice(-1));

export function gutterWidth(s: Surface, maxLine: number): number {
  return (String(Math.max(1, maxLine)).length + 2) * s.charWidth;
}

/** Content size of a morph, for the scroll area. */
export function morphSize(s: Surface, v: MorphView, maxCols: number, arc: number): { width: number; height: number } {
  const g = gutterWidth(s, maxLine(v));
  return {
    width: g + THEME.padX + (maxCols + arc + 2) * s.charWidth,
    height: THEME.padY * 2 + Math.max(v.numbers.before.length, v.numbers.after.length) * THEME.lineHeight,
  };
}

/** Draws one frame: line bands, glyphs, and a gutter whose numbers cross-fade before → after. */
export function drawMorph(s: Surface, f: FrameState, v: MorphView): void {
  const { ctx, charWidth: cw } = s;
  const LH = THEME.lineHeight;
  const g = gutterWidth(s, maxLine(v));
  const ox = g + THEME.padX - v.scrollX;
  const oy = THEME.padY - v.scrollY;
  const visible = (y: number, h = 1) => oy + (y + h) * LH >= 0 && oy + y * LH <= s.height;

  // Bands: full-width line highlights.
  for (const b of f.bands) {
    if (b.opacity <= 0.01 || !visible(b.y, b.h)) continue;
    let fill: string;
    let edge: string;
    switch (b.kind) {
      case "delete":
        fill = rgba(THEME.pink, 0.16 * b.opacity);
        edge = rgba(THEME.pink, b.opacity);
        break;
      case "insert":
        fill = rgba(THEME.mint, 0.13 * b.opacity);
        edge = rgba(THEME.mint, b.opacity);
        break;
      case "move":
        fill = rgba(THEME.sky, 0.05 + 0.12 * b.emphasis);
        edge = rgba(THEME.sky, 0.35 + 0.65 * b.emphasis);
        break;
      case "edit":
        fill = rgba(THEME.vio, 0.06);
        edge = rgba(THEME.vio, 0.5);
        break;
      case "shift":
        fill = rgba(THEME.sky, 0.03);
        edge = rgba(THEME.sky, 0.25);
        break;
      case "fold":
        fill = rgba(THEME.bg, 0.6);
        edge = rgba(THEME.dim, 0.3);
        break;
    }
    const x = g + b.x * cw - v.scrollX;
    const y = oy + b.y * LH;
    ctx.globalAlpha = 1;
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, s.width - x, b.h * LH);
    ctx.fillStyle = edge;
    ctx.fillRect(x, y, 3, b.h * LH);
  }

  // Glyphs.
  ctx.font = codeFont();
  let italic = false;
  for (const gl of f.glyphs) {
    if (gl.opacity <= 0.01 || !visible(gl.y)) continue;
    const st = gl.style;
    const color = st.rename ? THEME.vio : st.role === "delete" ? THEME.pink : st.role === "insert" ? THEME.mint : tokenColor(st.token);
    const wantItalic = st.token === "comment";
    if (wantItalic !== italic) {
      ctx.font = codeFont(wantItalic);
      italic = wantItalic;
    }
    ctx.globalAlpha = gl.opacity;
    ctx.fillStyle = color;
    ctx.fillText(gl.text, ox + gl.x * cw, oy + (gl.y + 0.5) * LH);
  }
  if (italic) ctx.font = codeFont();

  // Gutter, drawn last so horizontally scrolled code slides under it.
  ctx.globalAlpha = 1;
  ctx.fillStyle = THEME.panel;
  ctx.fillRect(0, 0, g, s.height);
  ctx.fillStyle = THEME.line;
  ctx.fillRect(g - 1, 0, 1, s.height);
  const u = travelProgress(f.t);
  ctx.textAlign = "right";
  ctx.fillStyle = THEME.dim;
  const numbers = (lines: number[], alpha: number) => {
    if (alpha <= 0.01) return;
    ctx.globalAlpha = alpha * 0.8;
    lines.forEach((n, r) => {
      if (visible(r)) ctx.fillText(n === 0 ? "⋯" : String(n), g - cw, oy + (r + 0.5) * LH);
    });
  };
  numbers(v.numbers.before, 1 - u);
  numbers(v.numbers.after, u);
  ctx.textAlign = "left";
  ctx.globalAlpha = 1;
}
