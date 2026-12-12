import type { TokenKind } from "../engine/index.ts";
import { DEFAULT_TIMELINE, type TimelineConfig } from "./config.ts";
import type { BandKind, GlyphRole, MorphPlan } from "./plan.ts";

export interface GlyphStyle {
  token: TokenKind;
  role: GlyphRole;
  rename: boolean;
}

export interface Glyph {
  text: string;
  /** Visual column (may be fractional mid-animation). */
  x: number;
  /** 0-based line (may be fractional mid-animation). */
  y: number;
  opacity: number;
  style: GlyphStyle;
  op: string;
}

/** A line highlight at time t. y/h in lines, x is the arc offset in columns. */
export interface Band {
  kind: BandKind;
  op: string;
  x: number;
  y: number;
  h: number;
  opacity: number;
  /** 0..1: how strongly to draw it now (moves peak mid-arc). */
  emphasis: number;
}

export interface FrameState {
  t: number;
  /** Height of the code in lines at this t. */
  height: number;
  glyphs: Glyph[];
  bands: Band[];
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const ease = (x: number) => x * x * (3 - 2 * x);
const seg = (t: number, [a, b]: readonly [number, number]) => ease(clamp01((t - a) / (b - a)));

/** How far the travel phase has got at t: 0 before it starts, 1 once it ends (eased). */
export function travelProgress(t: number, cfg: TimelineConfig = DEFAULT_TIMELINE): number {
  return seg(clamp01(t), cfg.travel);
}

/** Pure: the state of every glyph at time t. No hidden state; playback is just advancing t. */
export function frame(plan: MorphPlan, t: number, cfg: TimelineConfig = DEFAULT_TIMELINE): FrameState {
  t = clamp01(t);
  const u = seg(t, cfg.travel);
  const p = clamp01((t - cfg.travel[0]) / (cfg.travel[1] - cfg.travel[0]));
  // Exactly 0 at both ends: sin(π) is not 0 in floating point, and t = 1 must land on the after text.
  const arc = p === 0 || p === 1 ? 0 : Math.sin(Math.PI * p) * cfg.arc;
  const glyphs: Glyph[] = plan.glyphs.map((g) => {
    let opacity = 1;
    switch (g.role) {
      case "delete":
        opacity = 1 - seg(t, cfg.fadeOut);
        break;
      case "insert":
        opacity = seg(t, cfg.fadeIn);
        break;
      case "swapOut":
        opacity = 1 - seg(t, cfg.swapOut);
        break;
      case "swapIn":
        opacity = seg(t, cfg.swapIn);
        break;
    }
    return {
      text: g.text,
      x: g.x0 + (g.x1 - g.x0) * u + (g.moving ? arc : 0),
      y: g.y0 + (g.y1 - g.y0) * u,
      opacity,
      style: { token: g.token, role: g.role, rename: g.rename },
      op: g.op,
    };
  });
  const swing = arc === 0 ? 0 : arc / cfg.arc;
  const bands: Band[] = plan.bands.map((b) => ({
    kind: b.kind,
    op: b.op,
    x: b.moving ? arc : 0,
    y: b.y0 + (b.y1 - b.y0) * u,
    h: b.h0 + (b.h1 - b.h0) * u,
    opacity: b.kind === "delete" ? 1 - seg(t, cfg.fadeOut) : b.kind === "insert" ? seg(t, cfg.fadeIn) : 1,
    emphasis: b.moving ? swing : 1,
  }));
  return { t, height: plan.linesBefore + (plan.linesAfter - plan.linesBefore) * u, glyphs, bands };
}
