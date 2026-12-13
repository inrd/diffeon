import { getTokenizer, type Token } from "../engine/index.ts";
import { myers } from "../engine/myers.ts";
import { foldLabel, REGIONS, visualColumns } from "../timeline/index.ts";
import { codeFont, type Surface } from "./canvas.ts";
import { gutterWidth } from "./morph.ts";
import { rgba, THEME, tokenColor } from "./theme.ts";

export type ClassicKind = "same" | "del" | "ins";

export interface ClassicLine {
  kind: ClassicKind;
  /** 1-based line number on its side. */
  line: number;
  text: string;
  /** Wrap mode: the piece of `text` this row shows, as [from, to) character offsets. */
  seg?: Seg;
  /** Wrap mode: a later piece of a wrapped line (drawn without its line number). */
  cont?: boolean;
}

/** A piece of a line: [from, to) character offsets. */
export type Seg = readonly [number, number];

/**
 * One row of a unified diff: a line from before (del), after (ins), or both (same), or a fold that
 * stands for a run of unchanged lines (no line numbers; `text` is its label).
 */
export interface UnifiedRow {
  kind: ClassicKind | "fold";
  before: number | null;
  after: number | null;
  text: string;
  /** Wrap mode: the piece of `text` this row shows, as [from, to) character offsets. */
  seg?: Seg;
  /** Wrap mode: a later piece of a wrapped line; it keeps the line's numbers but doesn't show them. */
  cont?: boolean;
}

/** One row of a split diff: left is before, right is after; either can be empty. A fold row has
 *  neither side and carries its label. */
export interface SplitRow {
  left: ClassicLine | null;
  right: ClassicLine | null;
  fold?: string;
}

/**
 * Pure: a classic exact-line diff of two line windows (what `git diff` would show), as unified
 * rows. `firstBefore` / `firstAfter` are the 1-based numbers of the first line of each window.
 */
export function unifiedRows(before: string[], after: string[], firstBefore = 1, firstAfter = 1): UnifiedRow[] {
  const ids = new Map<string, number>();
  const id = (s: string) => {
    let v = ids.get(s);
    if (v === undefined) ids.set(s, (v = ids.size));
    return v;
  };
  const matches = myers(before.map(id), after.map(id));
  const rows: UnifiedRow[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...matches, [before.length, after.length] as [number, number]]) {
    while (i < x) rows.push({ kind: "del", before: firstBefore + i, after: null, text: before[i++]! });
    while (j < y) rows.push({ kind: "ins", before: null, after: firstAfter + j, text: after[j++]! });
    if (x < before.length && y < after.length) {
      rows.push({ kind: "same", before: firstBefore + x, after: firstAfter + y, text: after[y]! });
      i = x + 1;
      j = y + 1;
    }
  }
  return rows;
}

/**
 * Pure: folds long runs of unchanged rows into one "⋯ n unchanged lines" row, as the morph view
 * does: `context` rows stay visible at each end of a run, and so do rows for which `keep` is true
 * (a note or focus target), with `context` rows around them. A piece is folded only when at least
 * `min` rows would be hidden.
 */
export function foldRows(rows: readonly UnifiedRow[], keep: (r: UnifiedRow) => boolean, context = REGIONS.context, min = REGIONS.foldMin): UnifiedRow[] {
  const out: UnifiedRow[] = [];
  for (let a = 0; a < rows.length; ) {
    if (rows[a]!.kind !== "same") {
      out.push(rows[a++]!);
      continue;
    }
    let b = a;
    while (b + 1 < rows.length && rows[b + 1]!.kind === "same") b++;
    // Rows of the run that stay visible.
    const shown = new Set<number>();
    for (let k = a; k <= b; k++) {
      if (k < a + context || k > b - context) shown.add(k);
      if (keep(rows[k]!)) for (let j = k - context; j <= k + context; j++) shown.add(j);
    }
    for (let k = a; k <= b; ) {
      if (shown.has(k)) {
        out.push(rows[k++]!);
        continue;
      }
      let e = k;
      while (e + 1 <= b && !shown.has(e + 1)) e++;
      const n = e - k + 1;
      if (n >= min) out.push({ kind: "fold", before: null, after: null, text: foldLabel(n) });
      else out.push(...rows.slice(k, e + 1));
      k = e + 1;
    }
    a = b + 1;
  }
  return out;
}

/** Pure: side-by-side rows; each run of deletions is paired up with the insertions that follow it. */
export function splitRows(rows: UnifiedRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  for (let k = 0; k < rows.length; ) {
    const r = rows[k]!;
    if (r.kind === "fold") {
      out.push({ left: null, right: null, fold: r.text });
      k++;
      continue;
    }
    if (r.kind === "same") {
      out.push({ left: { kind: "same", line: r.before!, text: r.text }, right: { kind: "same", line: r.after!, text: r.text } });
      k++;
      continue;
    }
    const dels: ClassicLine[] = [];
    const ins: ClassicLine[] = [];
    while (k < rows.length && rows[k]!.kind === "del") dels.push({ kind: "del", line: rows[k]!.before!, text: rows[k++]!.text });
    while (k < rows.length && rows[k]!.kind === "ins") ins.push({ kind: "ins", line: rows[k]!.after!, text: rows[k++]!.text });
    for (let n = 0; n < Math.max(dels.length, ins.length); n++) out.push({ left: dels[n] ?? null, right: ins[n] ?? null });
  }
  return out;
}

/**
 * Pure: where a line breaks to fit `width` visual columns, as [from, to) character pieces. A break
 * goes after the last whitespace of a piece when that keeps at least half of it, else mid-word.
 * Tabs keep their width on the original line, so pieces line up with the unwrapped line.
 */
export function wrapSegments(text: string, width: number, tab: number): Seg[] {
  const cols = visualColumns(text, tab);
  const w = Math.max(1, Math.floor(width));
  const out: Seg[] = [];
  let from = 0;
  while (cols[text.length]! - cols[from]! > w) {
    let to = from + 1;
    while (to < text.length && cols[to + 1]! - cols[from]! <= w) to++;
    for (let b = to; b > from && cols[b]! - cols[from]! >= w / 2; b--) {
      if (/\s/.test(text[b - 1]!) && !/\s/.test(text[b]!)) {
        to = b;
        break;
      }
    }
    out.push([from, to]);
    from = to;
  }
  out.push([from, text.length]);
  return out;
}

/** Pure: unified rows with every line longer than `width` columns broken over several rows. */
export function wrapUnified(rows: readonly UnifiedRow[], width: number, tab: number): UnifiedRow[] {
  return rows.flatMap((r) => (r.kind === "fold" ? [r] : wrapSegments(r.text, width, tab).map((seg, k) => ({ ...r, seg, ...(k ? { cont: true } : {}) }))));
}

/**
 * Pure: split rows with long lines broken over several rows. Both halves of a row take as many rows
 * as the longer one needs; the shorter side carries on with empty pieces of the same line, so its
 * colour and line stay with it.
 */
export function wrapSplit(rows: readonly SplitRow[], width: number, tab: number): SplitRow[] {
  const out: SplitRow[] = [];
  for (const r of rows) {
    if (r.fold !== undefined) {
      out.push(r);
      continue;
    }
    const segs = (c: ClassicLine | null) => (c ? wrapSegments(c.text, width, tab) : []);
    const l = segs(r.left);
    const rt = segs(r.right);
    const piece = (c: ClassicLine | null, s: Seg[], k: number): ClassicLine | null => {
      if (!c) return null;
      const seg = s[k] ?? ([c.text.length, c.text.length] as const);
      return { ...c, seg, ...(k ? { cont: true } : {}) };
    };
    for (let k = 0; k < Math.max(l.length, rt.length); k++) out.push({ left: piece(r.left, l, k), right: piece(r.right, rt, k) });
  }
  return out;
}

/** Columns of code a unified row has room for at this surface width (wrap mode). */
export function unifiedWrapWidth(s: Surface, rows: readonly UnifiedRow[]): number {
  const maxLine = rows.reduce((m, r) => Math.max(m, r.before ?? 0, r.after ?? 0), 1);
  return Math.max(20, Math.floor((s.width - 2 * gutterWidth(s, maxLine) - 2 * s.charWidth - 2 * THEME.padX) / s.charWidth));
}

/** Columns of code each half of a split row has room for (wrap mode). */
export function splitWrapWidth(s: Surface, rows: readonly SplitRow[]): number {
  const maxLine = rows.reduce((m, r) => Math.max(m, r.left?.line ?? 0, r.right?.line ?? 0), 1);
  return Math.max(20, Math.floor((Math.floor(s.width / 2) - gutterWidth(s, maxLine) - 2 * THEME.padX) / s.charWidth));
}

export interface ClassicView {
  scrollX: number;
  scrollY: number;
  language: string;
  tabSize: number;
  /** The syntax tokens of a 1-based line, when the file has them; else lines are tokenized. */
  tokens?: (side: "before" | "after", line: number) => Token[] | undefined;
}

const maxCols = (texts: Iterable<string>, tab: number) => {
  let m = 0;
  for (const t of texts) m = Math.max(m, visualColumns(t, tab).at(-1) ?? 0);
  return m;
};

export function unifiedSize(s: Surface, rows: UnifiedRow[], tab: number, wrapped = false): { width: number; height: number } {
  if (wrapped) return { width: s.width, height: THEME.padY * 2 + rows.length * THEME.lineHeight };
  const maxLine = rows.reduce((m, r) => Math.max(m, r.before ?? 0, r.after ?? 0), 1);
  return {
    width: 2 * gutterWidth(s, maxLine) + 2 * s.charWidth + THEME.padX + (maxCols(rows.map((r) => r.text), tab) + 2) * s.charWidth,
    height: THEME.padY * 2 + rows.length * THEME.lineHeight,
  };
}

/** Split view always fits the viewport width; long lines are clipped per side. */
export function splitSize(s: Surface, rows: SplitRow[]): { width: number; height: number } {
  return { width: s.width, height: THEME.padY * 2 + rows.length * THEME.lineHeight };
}

/**
 * Draws a line's code (its tokens) at x. With `seg`, only that piece, moved to x: the whole line is
 * drawn and clipped, so a piece keeps the colours its tokens have on the full line.
 */
function drawCode(s: Surface, tokens: Token[], tab: number, text: string, x: number, y: number, seg?: Seg): void {
  const { ctx, charWidth: cw } = s;
  const cols = visualColumns(text, tab);
  const piece = seg && (seg[0] > 0 || seg[1] < text.length);
  if (seg && seg[0] >= seg[1]) return;
  if (piece) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y - THEME.lineHeight / 2, (cols[seg[1]]! - cols[seg[0]]!) * cw, THEME.lineHeight);
    ctx.clip();
    x -= cols[seg[0]]! * cw;
  }
  for (const t of tokens) {
    if (piece && (t.col >= seg[1] || t.col + t.text.length <= seg[0])) continue;
    ctx.font = codeFont(t.kind === "comment");
    ctx.fillStyle = tokenColor(t.kind);
    ctx.fillText(t.text, x + cols[t.col]! * cw, y);
  }
  if (piece) ctx.restore();
  ctx.font = codeFont();
}

/** A fold row: its label in the comment style, on a faint band. */
function drawFold(s: Surface, label: string, x: number, y: number, w: number, textX: number): void {
  s.ctx.fillStyle = rgba(THEME.line, 0.35);
  s.ctx.fillRect(x, y, w, THEME.lineHeight);
  s.ctx.font = codeFont(true);
  s.ctx.fillStyle = THEME.dim;
  s.ctx.fillText(label, textX, y + THEME.lineHeight / 2);
  s.ctx.font = codeFont();
}

function rowBackground(s: Surface, kind: ClassicKind | "fold", x: number, y: number, w: number): void {
  if (kind === "same" || kind === "fold") return;
  const c = kind === "del" ? THEME.pink : THEME.mint;
  s.ctx.fillStyle = rgba(c, kind === "del" ? 0.14 : 0.12);
  s.ctx.fillRect(x, y, w, THEME.lineHeight);
  s.ctx.fillStyle = c;
  s.ctx.fillRect(x, y, 3, THEME.lineHeight);
}

export function drawUnified(s: Surface, rows: UnifiedRow[], v: ClassicView): void {
  const { ctx, charWidth: cw } = s;
  const LH = THEME.lineHeight;
  const tok = getTokenizer(v.language);
  const maxLine = rows.reduce((m, r) => Math.max(m, r.before ?? 0, r.after ?? 0), 1);
  const g = gutterWidth(s, maxLine);
  const codeX = 2 * g + 2 * cw + THEME.padX - v.scrollX;
  const first = Math.max(0, Math.floor((v.scrollY - THEME.padY) / LH));
  const last = Math.min(rows.length, Math.ceil((v.scrollY - THEME.padY + s.height) / LH));
  ctx.globalAlpha = 1;
  for (let k = first; k < last; k++) {
    const r = rows[k]!;
    const y = THEME.padY + k * LH - v.scrollY;
    if (r.kind === "fold") {
      drawFold(s, r.text, 0, y, s.width, codeX);
      continue;
    }
    rowBackground(s, r.kind, 0, y, s.width);
    const toks = (r.kind === "del" ? r.before !== null && v.tokens?.("before", r.before) : r.after !== null && v.tokens?.("after", r.after)) || tok.tokenize(r.text);
    drawCode(s, toks, v.tabSize, r.text, codeX, y + LH / 2, r.seg);
  }
  // Gutter: before number, after number, sign.
  ctx.fillStyle = THEME.panel;
  ctx.fillRect(0, 0, 2 * g + 2 * cw, s.height);
  ctx.textAlign = "right";
  for (let k = first; k < last; k++) {
    const r = rows[k]!;
    const y = THEME.padY + k * LH - v.scrollY;
    rowBackground(s, r.kind, 0, y, 2 * g + 2 * cw);
    if (r.cont) continue;
    ctx.fillStyle = THEME.dim;
    if (r.before !== null) ctx.fillText(String(r.before), g - cw, y + LH / 2);
    if (r.after !== null) ctx.fillText(String(r.after), 2 * g - cw, y + LH / 2);
    ctx.fillStyle = r.kind === "del" ? THEME.pink : r.kind === "ins" ? THEME.mint : THEME.dim;
    ctx.fillText(r.kind === "del" ? "-" : r.kind === "ins" ? "+" : "", 2 * g + cw, y + LH / 2);
  }
  ctx.textAlign = "left";
}

export function drawSplit(s: Surface, rows: SplitRow[], v: ClassicView): void {
  const { ctx, charWidth: cw } = s;
  const LH = THEME.lineHeight;
  const tok = getTokenizer(v.language);
  const maxLine = rows.reduce((m, r) => Math.max(m, r.left?.line ?? 0, r.right?.line ?? 0), 1);
  const g = gutterWidth(s, maxLine);
  const half = Math.floor(s.width / 2);
  const first = Math.max(0, Math.floor((v.scrollY - THEME.padY) / LH));
  const last = Math.min(rows.length, Math.ceil((v.scrollY - THEME.padY + s.height) / LH));
  ctx.globalAlpha = 1;
  for (const [side, x0] of [["left", 0], ["right", half]] as const) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, 0, half, s.height);
    ctx.clip();
    for (let k = first; k < last; k++) {
      const row = rows[k]!;
      const c = row[side];
      const y = THEME.padY + k * LH - v.scrollY;
      if (row.fold !== undefined) {
        drawFold(s, row.fold, x0, y, half, x0 + g + THEME.padX);
        continue;
      }
      if (!c) {
        ctx.fillStyle = rgba(THEME.bg, 0.5);
        ctx.fillRect(x0, y, half, LH);
        continue;
      }
      rowBackground(s, c.kind, x0, y, half);
      if (!c.cont) {
        ctx.textAlign = "right";
        ctx.fillStyle = THEME.dim;
        ctx.fillText(String(c.line), x0 + g - cw, y + LH / 2);
        ctx.textAlign = "left";
      }
      const toks = v.tokens?.(side === "left" ? "before" : "after", c.line) ?? tok.tokenize(c.text);
      drawCode(s, toks, v.tabSize, c.text, x0 + g + THEME.padX - v.scrollX, y + LH / 2, c.seg);
    }
    ctx.restore();
  }
  ctx.fillStyle = THEME.line;
  ctx.fillRect(half - 1, 0, 1, s.height);
}
