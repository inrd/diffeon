import { THEME } from "./theme.ts";

/** A canvas that fills its CSS box at device-pixel resolution and draws in CSS pixels. */
export interface Surface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** Width of one monospace character, in CSS pixels. */
  charWidth: number;
}

export function createSurface(canvas: HTMLCanvasElement): Surface {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("canvas 2D is not available");
  const s: Surface = { canvas, ctx, width: 0, height: 0, charWidth: 8 };
  return s;
}

/** Match the backing store to the CSS size and the current devicePixelRatio. */
export function resizeSurface(s: Surface, cssWidth: number, cssHeight: number): void {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cssWidth * dpr));
  const h = Math.max(1, Math.round(cssHeight * dpr));
  if (s.canvas.width !== w || s.canvas.height !== h) {
    s.canvas.width = w;
    s.canvas.height = h;
  }
  s.canvas.style.width = `${cssWidth}px`;
  s.canvas.style.height = `${cssHeight}px`;
  s.width = cssWidth;
  s.height = cssHeight;
  s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  s.ctx.font = codeFont();
  s.ctx.textBaseline = "middle";
  s.charWidth = s.ctx.measureText("M".repeat(100)).width / 100;
}

export const codeFont = (italic = false) => `${italic ? "italic " : ""}${THEME.fontSize}px ${THEME.font}`;

export function clear(s: Surface): void {
  s.ctx.globalAlpha = 1;
  s.ctx.fillStyle = THEME.panel;
  s.ctx.fillRect(0, 0, s.width, s.height);
}
