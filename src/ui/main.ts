import { clear, createSurface, resizeSurface } from "../render/canvas.ts";
import { drawSplit, drawUnified, splitSize, unifiedSize } from "../render/classic.ts";
import { drawMorph, morphSize } from "../render/morph.ts";
import { DEFAULT_TIMELINE, frame, type RegionAnchor } from "../timeline/index.ts";
import { THEME, rgba } from "../render/theme.ts";
import type { ReviewComment, ReviewDraft, Side, Verdict } from "../types/comments.ts";
import type { Note, TourStep } from "../types/notes.ts";
import type { OpKind } from "../types/ops.ts";
import type { ChangesetMessage, FocusMessage, NotesMessage, SendReviewMessage, ServerMessage } from "../types/session.ts";
import { carrier, type Carry as Carry } from "../engine/anchors.ts";
import { carryComments, checkComments, lineLabel, noteFor, opFor, pickMorph, pickSplit, pickUnified, regionSelection, select, sortComments, type LinePick, type Selection } from "./comments.ts";
import { anchorKey, carryRegion, FileModel, hunkLabel, stops, type Stop, type View } from "./model.ts";
import {
  claimLabel,
  coverage,
  firstRow,
  inlineMarkdown,
  morphRowLines,
  rangeLabel,
  regionFor,
  sidebarLists,
  splitRowLines,
  stackTops,
  stepAnchor,
  stopInRegion,
  tourStops,
  unifiedRowLines,
  type RowLines,
  type UncoveredRegion,
} from "./notes.ts";
import type { LineRange } from "../types/ops.ts";

const cfg = DEFAULT_TIMELINE;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};
const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Array<Node | string>) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const stage = $("stage");
const sizer = $("sizer");
const canvas = $<HTMLCanvasElement>("canvas");
const slider = $<HTMLInputElement>("t");
const surface = createSurface(canvas);

const state = {
  files: [] as FileModel[],
  stops: [] as Stop[],
  at: 0,
  t: 0,
  playing: false,
  last: 0,
  layout: "unified" as "unified" | "split",
  session: "",
  ws: null as WebSocket | null,
  connected: false,
  /** The draft review: comments so far, and the line selection the composer is open for. */
  comments: [] as ReviewComment[],
  selection: null as Selection | null,
  /** The agent's notes and tour, as the server resolved them. */
  notes: [] as Note[],
  tour: [] as TourStep[],
  /** Bumped whenever notes change, so the inline cards know to rebuild. */
  notesRev: 0,
  /** Position in tourStops(), -1 before the first `n`. */
  tourAt: -1,
  /** The first notes message has arrived: a tour opens on its first stop only then (SOL-209). */
  notesSeen: false,
  /** The tour sits on stop 1 only because the page opened there; a `focus` puts it back before it. */
  tourAuto: false,
  /** Lines `diffeon focus` pointed at so far; their regions keep showing them (SOL-204). */
  focused: [] as Anchor[],
  /** Lines highlighted by `diffeon focus` or the current tour stop. Cleared by other navigation. */
  mark: null as Anchor | null,
  /** The note the tour or a click is showing. */
  activeNote: null as string | null,
  /** Note just added live; highlighted for a moment in the sidebar. */
  fresh: null as string | null,
  collapsed: new Set<string>(),
  /** A changeset has been shown; later changeset messages are watch-mode updates. */
  loaded: false,
  watching: false,
  updatedAt: null as Date | null,
};

interface Anchor {
  file: string;
  side: Side;
  lines: LineRange;
}

// ---- connection ----

function connect(): void {
  state.session = new URLSearchParams(location.search).get("session") ?? "";
  const ws = new WebSocket(`ws://${location.host}/ws?session=${encodeURIComponent(state.session)}`);
  state.ws = ws;
  ws.onopen = () => {
    state.connected = true;
    renderReview();
  };
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data)) as ServerMessage;
    if (msg.version !== 1) return status(`unsupported message version ${String(msg.version)}`);
    switch (msg.type) {
      case "changeset":
        return state.loaded ? update(msg) : load(msg);
      case "waiting":
        return setWaiting(msg.agents);
      case "notes":
        return setNotes(msg);
      case "focus":
        return focusOn(msg);
      case "sent":
        return sent(msg.sentAt, msg.delivered);
      case "rejected":
        $("sendState").textContent = `Not sent: ${msg.reason}`;
        $<HTMLButtonElement>("send").disabled = false;
        return;
    }
  };
  ws.onclose = () => {
    state.connected = false;
    renderReview();
    status("Disconnected: the diffeon session has ended.");
  };
}

function status(text: string): void {
  document.querySelector(".status")?.remove();
  document.body.append(h("div", { className: "status", role: "status", textContent: text }));
}

function load(msg: ChangesetMessage): void {
  state.loaded = true;
  state.watching = msg.watching === true;
  state.files = msg.files.map((f) => new FileModel(f, anchorsFor(f.ops.path)));
  state.stops = stops(state.files);
  renderHeader(msg);
  restoreDraft();
  // Opening the page is not browsing: the tour doesn't move here. If the agent gave a tour, the
  // notes message that follows opens it on its first stop.
  go(0, true, false);
}

function renderHeader(msg: ChangesetMessage): void {
  const time = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const src = $("source");
  src.textContent = `${msg.source.before} → ${msg.source.after}`;
  if (state.watching) {
    src.append(h("span", { className: "live", textContent: state.updatedAt ? ` · updated ${time(state.updatedAt)}` : " · watching" }));
    src.title = "Updates live as files change (--watch)";
  }
  let del = 0;
  let ins = 0;
  for (const f of msg.files) {
    del += f.ops.summary.changedLines.deleted;
    ins += f.ops.summary.changedLines.inserted;
  }
  $("totals").textContent = `${msg.files.length} file${msg.files.length === 1 ? "" : "s"} · ${state.stops.filter((s) => s.region >= 0).length} regions · −${del} +${ins} lines really changed`;
}

/**
 * A new version of the changeset (watch mode). What the human was doing carries over:
 * - the current file and region, when the region's lines are still part of a region (else the
 *   file's nearest region, else the stop at the same position); playback position, playing state
 *   and scroll are kept while the region is the same one;
 * - morph/classic choices of regions that still exist;
 * - the draft's comments and the open comment box, whose lines follow their text (carryComments);
 *   comments whose lines are gone stay in the draft, marked outdated;
 * - the focus/tour highlight, when its lines still exist.
 * Notes are carried by the server, which sends them right after this message.
 */
function update(msg: ChangesetMessage): void {
  const prev = state.files;
  const was = current();
  const carry = carrier(
    prev.map((f) => ({ path: f.file.ops.path, before: f.file.before, after: f.file.after })),
    msg.files.map((f) => ({ path: f.ops.path, before: f.before, after: f.after })),
  );
  // Notes follow right after this message, carried by the server; regions are re-anchored then.
  state.focused = state.focused.flatMap((a) => {
    const lines = carry(a.file, a.side, a.lines);
    return lines ? [{ ...a, lines }] : [];
  });
  state.files = msg.files.map((f) => new FileModel(f, anchorsFor(f.ops.path)));
  state.stops = stops(state.files);
  const byPath = new Map(state.files.map((f, i) => [f.file.ops.path, i]));

  for (const old of prev) {
    const fi = byPath.get(old.file.ops.path);
    if (fi === undefined) continue;
    const nf = state.files[fi]!;
    for (const [k, v] of old.override) {
      const nk = carryRegion(old.file.ops.path, old.regions[k]!, nf.regions, carry);
      if (nk >= 0 && v !== nf.defaultView(nk)) nf.override.set(nk, v);
    }
  }

  // Where to stand now.
  let at = -1;
  let same = false;
  if (was) {
    const path = was.file.file.ops.path;
    const fi = byPath.get(path);
    if (fi !== undefined) {
      const nf = state.files[fi]!;
      const nk = was.region === null ? -1 : carryRegion(path, was.file.regions[was.region]!, nf.regions, carry);
      same = nk >= 0 || (was.region === null && nf.regions.length === 0);
      at = state.stops.findIndex((s) => s.file === fi && (nk < 0 || s.region === nk));
      if (!same && was.region !== null && nf.regions.length) {
        const r = was.file.regions[was.region]!;
        const k = regionFor(nf.regions, "after", r.after.end >= r.after.start ? r.after : { start: r.after.start, end: r.after.start });
        if (k >= 0) at = state.stops.findIndex((s) => s.file === fi && s.region === k);
      }
    }
    if (at < 0) at = Math.min(state.at, state.stops.length - 1);
  }

  const files = state.files.map((m) => m.file.ops);
  state.comments = sortComments(carryComments(state.comments, carry, files), fileOrder());
  if (state.selection && !state.selection.outdated) {
    const lines = carry(state.selection.file, state.selection.side, state.selection.lines);
    state.selection = lines ? { ...state.selection, lines } : { ...state.selection, outdated: true };
    composerLabel();
  }
  if (state.mark) {
    const lines = carry(state.mark.file, state.mark.side, state.mark.lines);
    state.mark = lines ? { ...state.mark, lines } : null;
  }
  saveDraft();

  state.updatedAt = new Date();
  renderHeader(msg);
  if (same) {
    state.at = Math.max(0, at);
    // Keep t and playback; frames are a pure function of t, so a running tick just draws the new plan.
    renderAll();
  } else {
    const mark = state.mark;
    go(Math.max(0, at), false, false);
    state.mark = mark;
    renderAll();
  }
}

// ---- navigation ----

const current = () => {
  const s = state.stops[state.at];
  if (!s) return null;
  const file = state.files[s.file]!;
  return { s, file, region: s.region >= 0 ? s.region : null };
};

/**
 * Shows stop `at`. Browsing (`syncTour`) onto a region that holds a tour stop moves the tour to
 * that stop; a region without one leaves the tour where it was.
 */
function go(at: number, autoplay: boolean, syncTour = true): void {
  if (!state.stops.length) {
    renderAll();
    return;
  }
  state.at = Math.max(0, Math.min(state.stops.length - 1, at));
  const s = state.stops[state.at]!;
  if (syncTour && s.region >= 0) {
    const f = state.files[s.file]!;
    const stops = tourStops(state.notes, state.tour, fileOrder());
    let k = stopInRegion(stops, state.notes, f.file.ops.path, f.regions, s.region);
    // Past the tour come the regions it leaves out: browsing onto one moves there too.
    if (k < 0 && stops.length) {
      const u = uncovered().findIndex((r) => r.file === f.file.ops.path && r.region === s.region);
      if (u >= 0) k = stops.length + u;
    }
    if (k >= 0) {
      state.tourAt = k;
      state.tourAuto = false;
    }
  }
  state.mark = null;
  state.activeNote = null;
  state.t = 0;
  setPlaying(false);
  stage.scrollTo(0, 0);
  renderAll();
  const c = current();
  if (autoplay && c?.region !== null && c && c.file.view(c.region!) === "morph" && !reducedMotion.matches) setPlaying(true);
}

function goFile(file: number): void {
  const at = state.stops.findIndex((s) => s.file === file);
  if (at >= 0) go(at, true);
}

function toggleView(): void {
  const c = current();
  if (!c || c.region === null) return;
  const next: View = c.file.view(c.region) === "morph" ? "classic" : "morph";
  if (next === c.file.defaultView(c.region)) c.file.override.delete(c.region);
  else c.file.override.set(c.region, next);
  setPlaying(false);
  renderAll();
}

function setLayout(l: "unified" | "split"): void {
  state.layout = l;
  renderAll();
}

// ---- playback (t is the only animation state; frames are a pure function of it) ----

function setPlaying(p: boolean): void {
  const c = current();
  const canPlay = !!c && c.region !== null && c.file.view(c.region) === "morph";
  p = p && canPlay;
  if (p && reducedMotion.matches) {
    // No motion: jump straight to the other end.
    state.t = state.t >= 1 ? 0 : 1;
    p = false;
    draw();
  } else if (p && state.t >= 1) {
    state.t = 0;
  }
  state.playing = p;
  $("play").textContent = p ? "❚❚ Pause" : state.t >= 1 ? "↺ Replay" : "▶ Play";
  if (p) {
    state.last = performance.now();
    requestAnimationFrame(tick);
  }
}

function tick(now: number): void {
  if (!state.playing) return;
  state.t = Math.min(1, state.t + (now - state.last) / cfg.playMs);
  state.last = now;
  draw();
  if (state.t >= 1) setPlaying(false);
  else requestAnimationFrame(tick);
}

function scrub(t: number): void {
  setPlaying(false);
  state.t = Math.max(0, Math.min(1, t));
  draw();
  $("play").textContent = state.t >= 1 ? "↺ Replay" : "▶ Play";
}

// ---- rendering ----

function renderAll(): void {
  renderSidebar();
  renderBar();
  renderReview();
  renderNotes();
  draw();
}

const CHIP_KINDS: Array<[OpKind, string]> = [
  ["move", "moved"],
  ["edit", "edited"],
  ["rename", "renamed"],
  ["shift", "reflowed"],
  ["delete", "deleted"],
  ["insert", "inserted"],
];

function renderSidebar(): void {
  const c = current();
  const list = $("files");
  list.replaceChildren();
  state.files.forEach((f, i) => {
    const o = f.file.ops;
    const slash = o.path.lastIndexOf("/");
    const name = h("span", { className: "name" }, h("span", { className: `badge ${o.status}`, textContent: o.status[0]!.toUpperCase(), title: o.status }));
    const label = h("span");
    if (slash >= 0) label.append(h("span", { className: "dir", textContent: o.path.slice(0, slash + 1) }));
    label.append(o.path.slice(slash + 1));
    name.append(label);
    const chips = h("span", { className: "chips" });
    for (const [kind, word] of CHIP_KINDS) {
      const n = o.summary.ops[kind];
      if (n > 0) chips.append(h("span", { className: kind, textContent: `${n} ${word}` }));
    }
    if (o.status === "binary") chips.append("binary");
    else if (o.oldPath) chips.append(h("span", { textContent: `from ${o.oldPath}` }));
    if (!chips.childNodes.length) chips.append("no content change");
    const isCur = c?.s.file === i;
    const btn = h("button", { onclick: () => goFile(i) }, name, chips);
    const li = h("li", { className: `file${isCur ? " current" : ""}` }, btn);
    if (isCur && f.regions.length > 1) {
      const regions = h("ul", { className: "regions" });
      f.regions.forEach((r, k) => {
        const b = h("button", { textContent: hunkLabel(r), onclick: () => go(state.stops.findIndex((s) => s.file === i && s.region === k), true) });
        b.setAttribute("aria-current", String(c.region === k));
        regions.append(h("li", {}, b));
      });
      li.append(regions);
    }
    list.append(li);
    if (isCur) li.scrollIntoView({ block: "nearest" });
  });
}

function renderBar(): void {
  const c = current();
  const pressed = (id: string, on: boolean) => $(id).setAttribute("aria-pressed", String(on));
  $<HTMLButtonElement>("prev").disabled = state.at <= 0;
  $<HTMLButtonElement>("next").disabled = state.at >= state.stops.length - 1;
  $("pos").textContent = state.stops.length ? `${state.at + 1} / ${state.stops.length}` : "";
  // Why a region is classic by default lives in the Classic button's tooltip, not on screen.
  $("vClassic").title = "Classic diff (c)";
  if (!c) {
    $<HTMLButtonElement>("comment").disabled = true;
    $("path").textContent = state.files.length ? "" : "No changes";
    $("hunk").textContent = "";
    return;
  }
  const o = c.file.file.ops;
  $("path").textContent = o.oldPath ? `${o.oldPath} → ${o.path}` : o.path;
  if (c.region === null) {
    $("hunk").textContent = "";
  } else {
    const r = c.file.regions[c.region]!;
    $("hunk").textContent = c.file.whole
      ? `whole file · ${o.before.lines} → ${o.after.lines} lines`
      : `${hunkLabel(r)} · region ${c.region + 1} of ${c.file.regions.length}`;
    const reason = c.file.classicReason(c.region);
    if (reason) {
      const why = reason === "added-removed" ? "only adds or removes lines" : "is mostly rewritten";
      $("vClassic").title = `Classic by default: this region ${why} (c)`;
    }
  }
  const view = c.region === null ? null : c.file.view(c.region);
  pressed("vMorph", view === "morph");
  pressed("vClassic", view === "classic");
  pressed("lUnified", state.layout === "unified");
  pressed("lSplit", state.layout === "split");
  $("layoutTabs").classList.toggle("off", view !== "classic");
  $("player").classList.toggle("off", view !== "morph");
  $<HTMLButtonElement>("play").disabled = view !== "morph";
  $<HTMLButtonElement>("comment").disabled = c.region === null;
  slider.disabled = view !== "morph";
}

function draw(): void {
  const c = current();
  const empty = $("empty");
  const vw = stage.clientWidth;
  const vh = stage.clientHeight;
  resizeSurface(surface, vw, vh);
  canvas.style.transform = `translate(${stage.scrollLeft}px, ${stage.scrollTop}px)`;
  clear(surface);
  slider.value = String(Math.round(state.t * 1000));
  picker = null;
  rowLines = null;
  if (!c || c.region === null) {
    renderCards("");
    sizer.style.width = sizer.style.height = "0px";
    empty.hidden = false;
    empty.textContent = !c
      ? state.files.length
        ? ""
        : "No changes to review."
      : c.file.file.ops.status === "binary"
        ? "Binary file: nothing to morph."
        : "No content change.";
    return;
  }
  empty.hidden = true;
  const i = c.region;
  const r = c.file.regions[i]!;
  const scroll = { scrollX: stage.scrollLeft, scrollY: stage.scrollTop };
  let size: { width: number; height: number };
  let rowCount: number;
  if (c.file.view(i) === "morph") {
    const plan = c.file.plan(i);
    const numbers = numbersOf(c.file, i);
    const v = { ...scroll, numbers };
    size = morphSize(surface, v, c.file.cols(i), cfg.arc);
    drawMorph(surface, frame(plan, state.t, cfg), v);
    rowCount = Math.max(numbers.before.length, numbers.after.length);
    picker = (row) => pickMorph(numbers, row, state.t);
    rowLines = morphRowLines(numbers, state.t);
  } else {
    const cv = { ...scroll, language: c.file.file.ops.language, tabSize: cfg.tabSize };
    if (state.layout === "unified") {
      const rows = c.file.unified(i);
      size = unifiedSize(surface, rows, cfg.tabSize);
      drawUnified(surface, rows, cv);
      rowCount = rows.length;
      picker = (row) => pickUnified(rows, row);
      rowLines = unifiedRowLines(rows);
    } else {
      const rows = c.file.split(i);
      size = splitSize(surface, rows);
      drawSplit(surface, rows, cv);
      rowCount = rows.length;
      picker = (row, right) => pickSplit(rows, row, right);
      rowLines = splitRowLines(rows);
    }
  }
  const split = state.layout === "split" && c.file.view(i) === "classic";
  drawMarks(c.file.file.ops.path, rowCount, split);
  renderCards(c.file.file.ops.path);
  // The sizer gives the scroll area its extent; the canvas only ever covers the viewport.
  sizer.style.width = `${Math.ceil(size.width)}px`;
  sizer.style.height = `${Math.ceil(Math.max(size.height, cardsBottom))}px`;
}

/** Before/after line numbers of a region's morph rows (0 for a fold row). */
function numbersOf(file: FileModel, i: number): { before: number[]; after: number[] } {
  const plan = file.plan(i);
  const r = file.regions[i]!;
  return (
    plan.numbers ?? {
      before: Array.from({ length: plan.linesBefore }, (_, k) => r.before.start + k),
      after: Array.from({ length: plan.linesAfter }, (_, k) => r.after.start + k),
    }
  );
}

// ---- comments ----

/** Maps a canvas row (and, in split view, which half) to a file line; set by draw(). */
let picker: ((row: number, right: boolean) => LinePick | null) | null = null;
/** The file lines each drawn row shows, per side; set by draw(). */
let rowLines: RowLines[] | null = null;

/** Highlights the selection and marks lines that have comments, over the drawn rows. */
function drawMarks(path: string, rows: number, split: boolean): void {
  if (!picker) return;
  const { ctx } = surface;
  const LH = THEME.lineHeight;
  const first = Math.max(0, Math.floor((stage.scrollTop - THEME.padY) / LH));
  const last = Math.min(rows, Math.ceil((stage.scrollTop - THEME.padY + surface.height) / LH));
  const half = Math.floor(surface.width / 2);
  const sel = state.selection?.file === path ? state.selection : null;
  const mine = state.comments.filter((c) => c.file === path && !c.outdated);
  const notes = state.notes.filter((n) => n.file === path && !n.outdated);
  const mark = state.mark?.file === path ? state.mark : null;
  ctx.globalAlpha = 1;
  for (let row = first; row < last; row++) {
    const y = THEME.padY + row * LH - stage.scrollTop;
    // Notes and the focus mark go by every line a row shows (an unchanged unified row shows both sides).
    const rl = rowLines?.[row];
    for (const right of split ? [false, true] : [false]) {
      if (!rl) break;
      const x = split && right ? half : 0;
      const w = split ? half : surface.width;
      const shows = (a: Anchor) => {
        if (split && (a.side === "after") !== right) return false;
        const l = rl[a.side];
        return l !== null && l >= a.lines.start && l <= a.lines.end;
      };
      if (mark && shows(mark)) {
        ctx.fillStyle = rgba(THEME.mint, 0.12);
        ctx.fillRect(x, y, w, LH);
      }
      if (notes.some(shows)) {
        ctx.fillStyle = THEME.mint;
        ctx.fillRect(x + 4, y + 2, 3, LH - 4);
      }
    }
    for (const right of split ? [false, true] : [false]) {
      const p = picker(row, right);
      if (!p) continue;
      const x = split && right ? half : 0;
      const w = split ? half : surface.width;
      const inside = (r: { side: string; lines: { start: number; end: number } }) => r.side === p.side && p.line >= r.lines.start && p.line <= r.lines.end;
      if (sel && inside(sel)) {
        ctx.fillStyle = rgba(THEME.sky, 0.14);
        ctx.fillRect(x, y, w, LH);
      }
      if (mine.some(inside)) {
        ctx.fillStyle = THEME.vio;
        ctx.fillRect(x, y + 2, 3, LH - 4);
      }
    }
  }
}

function pickAt(e: MouseEvent): LinePick | null {
  if (!picker) return null;
  const rect = stage.getBoundingClientRect();
  const row = Math.floor((e.clientY - rect.top + stage.scrollTop - THEME.padY) / THEME.lineHeight);
  if (row < 0) return null;
  return picker(row, e.clientX - rect.left >= Math.floor(surface.width / 2));
}

function openComposer(sel: Selection): void {
  // A comment on a note's lines, or written while the tour shows a note, answers that note.
  state.selection = { ...sel, note: noteFor(state.notes, sel, state.activeNote) ?? null };
  $("composer").hidden = false;
  composerLabel();
  $<HTMLTextAreaElement>("composerBody").focus();
  draw();
}

function composerLabel(): void {
  const sel = state.selection;
  if (!sel) return;
  if (sel.outdated) {
    $("composerTarget").textContent = `${sel.file} · ${lineLabel(sel)} · these lines changed; the comment will be marked outdated`;
    return;
  }
  const f = state.files.find((m) => m.file.ops.path === sel.file);
  const op = f ? opFor(f.file.ops, sel) : undefined;
  $("composerTarget").textContent = `${sel.file} · ${lineLabel(sel)}${op ? ` · ${op}` : ""}`;
  composerNote();
}

/** "re: <note title> ✕": the note the comment will answer, which the human can detach. */
function composerNote(): void {
  const el = $("composerNote");
  const n = state.notes.find((x) => x.id === state.selection?.note);
  el.hidden = !n;
  if (!n) return el.replaceChildren();
  const detach = h("button", {
    type: "button",
    textContent: "✕",
    title: "Not about this note",
    onclick: () => {
      if (state.selection) state.selection.note = null;
      composerNote();
      $<HTMLTextAreaElement>("composerBody").focus();
    },
  });
  detach.setAttribute("aria-label", "Detach the note");
  el.replaceChildren("re: ", markdown(h("span", {}), noteTitle(n)), detach);
}

function closeComposer(): void {
  state.selection = null;
  $("composer").hidden = true;
  $<HTMLTextAreaElement>("composerBody").value = "";
  stage.focus();
  draw();
}

function addComment(): void {
  const sel = state.selection;
  const body = $<HTMLTextAreaElement>("composerBody").value;
  if (!sel || body.trim() === "") return;
  const f = state.files.find((m) => m.file.ops.path === sel.file);
  const c: ReviewComment = { file: sel.file, side: sel.side, lines: sel.lines, body };
  const op = f && !sel.outdated ? opFor(f.file.ops, sel) : undefined;
  if (op) c.op = op;
  if (sel.note) c.note = sel.note;
  if (sel.outdated) c.outdated = true;
  state.comments = sortComments([...state.comments, c], state.files.map((m) => m.file.ops.path));
  closeComposer();
  saveDraft();
  renderReview();
}

function commentOnRegion(): void {
  const c = current();
  if (!c || c.region === null) return;
  const sel = regionSelection(c.file.file.ops.path, c.file.regions[c.region]!);
  if (sel) openComposer(sel);
}

/** Jumps to the region that shows a comment's lines. */
function showComment(c: ReviewComment): void {
  if (c.outdated) return;
  const fi = state.files.findIndex((m) => m.file.ops.path === c.file);
  if (fi < 0) return;
  const regions = state.files[fi]!.regions;
  const k = regions.findIndex((r) => r[c.side].start <= c.lines.end && r[c.side].end >= c.lines.start);
  const at = state.stops.findIndex((s) => s.file === fi && (k < 0 || s.region === k));
  if (at >= 0) go(at, false);
  // Show the side the comment is on.
  if (k >= 0 && state.files[fi]!.view(k) === "morph") scrub(c.side === "before" ? 0 : 1);
}

const verdict = (): Verdict => (document.querySelector<HTMLInputElement>('input[name="verdict"]:checked')?.value as Verdict | undefined) ?? "none";
const setVerdict = (v: Verdict) => {
  const el = document.querySelector<HTMLInputElement>(`input[name="verdict"][value="${v}"]`);
  if (el) el.checked = true;
};

function renderReview(): void {
  const list = $("comments");
  list.replaceChildren();
  state.comments.forEach((c, i) => {
    const jump = c.outdated
      ? h("span", { className: "outdated", textContent: `${c.file} · ${lineLabel(c)} · outdated`, title: "These lines changed since the comment was written; it is sent marked outdated" })
      : h("button", { textContent: `${c.file} · ${lineLabel(c)}`, title: "Show these lines", onclick: () => showComment(c) });
    const del = h("button", {
      className: "del",
      textContent: "✕",
      title: "Delete comment",
      onclick: () => {
        state.comments.splice(i, 1);
        saveDraft();
        renderReview();
        draw();
      },
    });
    del.setAttribute("aria-label", "Delete comment");
    const li = h("li", { className: "comment" }, h("div", { className: "at" }, jump, del));
    const n = c.note !== undefined ? state.notes.find((x) => x.id === c.note) : undefined;
    if (n) li.append(h("div", { className: "re" }, "re: ", markdown(h("span", {}), noteTitle(n))));
    li.append(h("div", { className: "body", textContent: c.body }));
    list.append(li);
  });
  $("count").textContent = state.comments.length ? `· ${state.comments.length}` : "";
  $("noComments").hidden = state.comments.length > 0;
  // An empty changeset (watch mode: everything reverted) can still have comments to send.
  $<HTMLButtonElement>("send").disabled = !state.connected || (state.files.length === 0 && state.comments.length === 0);
}

function setWaiting(agents: number): void {
  const el = $("sendState");
  if (el.dataset.kind === "sent" && agents === 0) return;
  el.dataset.kind = "waiting";
  el.classList.toggle("waiting", agents > 0);
  el.textContent = agents > 0 ? "An agent is waiting for your review." : "";
}

function sendReview(): void {
  if (!state.ws || !state.connected) return;
  const review: ReviewDraft = { verdict: verdict(), summary: $<HTMLTextAreaElement>("summary").value, comments: state.comments };
  const msg: SendReviewMessage = { version: 1, type: "review", review };
  $<HTMLButtonElement>("send").disabled = true;
  state.ws.send(JSON.stringify(msg));
}

function sent(at: string, delivered: boolean): void {
  state.comments = [];
  $<HTMLTextAreaElement>("summary").value = "";
  setVerdict("none");
  saveDraft();
  renderReview();
  draw();
  const el = $("sendState");
  el.dataset.kind = "sent";
  el.classList.remove("waiting");
  const time = new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  el.textContent = delivered ? `Sent to the agent at ${time}.` : `Sent at ${time}; the agent gets it on its next \`diffeon wait\`.`;
}

// The draft survives a reload of the page (not the end of the session).
const draftKey = () => `diffeon:draft:${state.session}`;
function saveDraft(): void {
  try {
    const d: ReviewDraft = { verdict: verdict(), summary: $<HTMLTextAreaElement>("summary").value, comments: state.comments };
    if (!d.comments.length && !d.summary && d.verdict === "none") sessionStorage.removeItem(draftKey());
    else sessionStorage.setItem(draftKey(), JSON.stringify(d));
  } catch {
    // Storage can be unavailable (private mode, quota): the draft just won't survive a reload.
  }
}
function restoreDraft(): void {
  try {
    const raw = sessionStorage.getItem(draftKey());
    if (!raw) return;
    const d = JSON.parse(raw) as ReviewDraft;
    state.comments = checkComments(d.comments, state.files.map((m) => m.file.ops));
    $<HTMLTextAreaElement>("summary").value = d.summary;
    setVerdict(d.verdict);
  } catch {
    // A corrupt draft is dropped.
  }
}

// ---- notes, tour, focus ----

const fileOrder = () => state.files.map((m) => m.file.ops.path);

/** Lines of `path` that must be shown in place: live notes, tour op stops, focus targets. */
function anchorsFor(path: string): RegionAnchor[] {
  const out: RegionAnchor[] = [];
  for (const n of state.notes) if (n.file === path && !n.outdated) out.push({ side: n.side, lines: n.lines });
  for (const s of state.tour) if (s.kind === "op" && s.file === path) out.push({ side: s.side, lines: s.lines });
  for (const a of state.focused) if (a.file === path) out.push({ side: a.side, lines: a.lines });
  return out;
}

/**
 * Rebuilds the regions of files whose anchors changed, so every anchor is inside a region (SOL-204).
 * Regions only grow or merge, so the current region and morph/classic choices carry over by lines;
 * the current stop keeps its playback position.
 */
function reanchor(): void {
  const keep: Carry = (_file, _side, lines) => lines;
  const was = current();
  let changed = false;
  state.files = state.files.map((f) => {
    const anchors = anchorsFor(f.file.ops.path);
    if (anchorKey(anchors) === f.anchorKey) return f;
    changed = true;
    const nf = new FileModel(f.file, anchors);
    for (const [k, v] of f.override) {
      const nk = carryRegion(f.file.ops.path, f.regions[k]!, nf.regions, keep);
      if (nk >= 0 && v !== nf.defaultView(nk)) nf.override.set(nk, v);
    }
    return nf;
  });
  if (!changed) return;
  state.stops = stops(state.files);
  if (!was) return;
  const fi = was.s.file;
  const nf = state.files[fi]!;
  const nk = was.region === null ? -1 : carryRegion(nf.file.ops.path, was.file.regions[was.region]!, nf.regions, keep);
  const at = state.stops.findIndex((s) => s.file === fi && (nk < 0 || s.region === nk));
  state.at = Math.max(0, at);
  renderAll();
}

function setNotes(msg: NotesMessage): void {
  state.notes = msg.notes;
  state.tour = msg.tour;
  renderAbout(msg.title, msg.description);
  state.notesRev++;
  reanchor();
  state.tourAt = Math.min(state.tourAt, tourLength() - 1);
  if (state.activeNote && state.notes.find((n) => n.id === state.activeNote)?.outdated) state.activeNote = null;
  if (msg.added) {
    state.fresh = msg.added;
    const id = msg.added;
    setTimeout(() => {
      if (state.fresh === id) {
        state.fresh = null;
        renderNotes();
      }
    }, 4000);
  }
  // The server sends the notes right after the changeset (and before any `focus`, which then
  // wins): a session with a tour opens on its first stop.
  const first = !state.notesSeen;
  state.notesSeen = true;
  if (first && state.tour.length && state.tourAt < 0 && tourStops(state.notes, state.tour, fileOrder()).length) {
    tourGo(0);
    state.tourAuto = true;
  }
  renderNotes();
  // Comments show the title of the note they answer: a restored draft gets it once notes arrive.
  renderReview();
  draw();
}

/**
 * The agent's title and description of the changeset, at the top. Open by default; the human can
 * fold it to its title, which is remembered for the session's tab.
 */
function renderAbout(title: string | undefined, description: string | undefined): void {
  const el = $("about");
  el.hidden = title === undefined && description === undefined;
  if (el.hidden) return;
  $("aboutTitle").replaceChildren(...markdown(h("span", {}), title ?? "About this change").childNodes);
  // Paragraphs are separated by blank lines; single line breaks stay as they are.
  $("aboutBody").replaceChildren(...(description ?? "").split(/\n\s*\n/).filter((p) => p.trim()).map((p) => markdown(h("p", {}), p.trim())));
  setAboutOpen(aboutOpen());
}

const aboutKey = () => `diffeon:about-folded:${state.session}`;
function aboutOpen(): boolean {
  try {
    return sessionStorage.getItem(aboutKey()) === null;
  } catch {
    return true;
  }
}
function setAboutOpen(open: boolean): void {
  $("aboutBody").hidden = open ? !$("aboutBody").childNodes.length : true;
  $("aboutHint").textContent = $("aboutBody").childNodes.length ? (open ? "Hide" : "Show") : "";
  $("aboutToggle").setAttribute("aria-expanded", String(open));
  try {
    if (open) sessionStorage.removeItem(aboutKey());
    else sessionStorage.setItem(aboutKey(), "1");
  } catch {
    // Without storage the choice just isn't remembered.
  }
  draw();
}

/** Jumps to the region showing `a`, on its side, and highlights it. */
function showAnchor(a: Anchor, note?: string): void {
  const fi = state.files.findIndex((m) => m.file.ops.path === a.file);
  if (fi < 0) return;
  const f = state.files[fi]!;
  const k = regionFor(f.regions, a.side, a.lines);
  const at = state.stops.findIndex((s) => s.file === fi && (k < 0 || s.region === k));
  if (at < 0) return;
  const morph = k >= 0 && f.view(k) === "morph";
  // After-side anchors play the morph to its end, where they are; before-side ones stay at t = 0.
  go(at, morph && a.side === "after", false);
  if (morph && a.side === "after" && !state.playing) scrub(1);
  state.mark = a;
  state.activeNote = note ?? null;
  if (note) state.collapsed.delete(note);
  const row = k >= 0 ? anchorRow(f, k, a.side, a.lines) : -1;
  if (row >= 0) stage.scrollTo(0, Math.max(0, THEME.padY + row * THEME.lineHeight - stage.clientHeight / 3));
  renderNotes();
  draw();
}

/** The row an anchor is drawn on once the region shows its side (morph: at that end). */
function anchorRow(f: FileModel, i: number, side: Side, lines: LineRange): number {
  if (f.view(i) === "morph") return firstRow(morphRowLines(numbersOf(f, i), side === "before" ? 0 : 1), side, lines);
  return firstRow(state.layout === "unified" ? unifiedRowLines(f.unified(i)) : splitRowLines(f.split(i)), side, lines);
}

/** What the agent's notes and tour leave out, for the current files and notes. */
function coverageNow() {
  return coverage(
    state.files.map((f) => ({ ops: f.file.ops, regions: f.regions })),
    state.notes,
    state.tour,
  );
}
const uncovered = () => coverageNow().uncovered;

/** Stops `n` / `p` step through: the tour (or the notes), then the regions with changes it leaves out. */
function tourLength(): number {
  const n = tourStops(state.notes, state.tour, fileOrder()).length;
  return n ? n + uncovered().length : 0;
}

function tourGo(i: number): void {
  const stops = tourStops(state.notes, state.tour, fileOrder());
  if (!stops.length) return;
  const extra = uncovered();
  state.tourAuto = false;
  state.tourAt = Math.max(0, Math.min(stops.length + extra.length - 1, i));
  if (state.tourAt >= stops.length) return showUncovered(extra[state.tourAt - stops.length]!);
  const a = stepAnchor(stops[state.tourAt]!, state.notes);
  if (a) showAnchor(a, a.note?.id);
  else renderNotes();
}

/** Shows a region the tour leaves out, at its first uncovered change. */
function showUncovered(u: UncoveredRegion): void {
  const o = u.ops[0]!;
  showAnchor({ file: u.file, side: o.side, lines: o.lines });
}

function focusOn(m: FocusMessage): void {
  // Focus replaces the tour's automatic opening: the human hasn't seen stop 1 yet, so `n` shows it.
  if (state.tourAuto) {
    state.tourAuto = false;
    state.tourAt = -1;
  }
  if (m.line !== undefined) {
    const a = { file: m.file, side: m.side, lines: { start: m.line, end: m.line } };
    state.focused.push(a);
    reanchor();
    return showAnchor(a);
  }
  const fi = state.files.findIndex((f) => f.file.ops.path === m.file);
  if (fi >= 0) goFile(fi);
}

/** Appends `text` as a safe subset of markdown (no HTML is ever parsed). */
function markdown(el: HTMLElement, text: string): HTMLElement {
  for (const t of inlineMarkdown(text)) el.append(t.kind === "text" ? t.text : h(t.kind, { textContent: t.text }));
  return el;
}

const noteTitle = (n: Note) => n.title ?? n.body.split("\n", 1)[0]!.slice(0, 80);

function renderNotes(): void {
  const panel = $("notesPanel");
  // The lane is there whenever the session has notes, so the code width doesn't jump between regions.
  $("lane").hidden = state.notes.length === 0;
  const stops = tourStops(state.notes, state.tour, fileOrder());
  panel.hidden = state.notes.length === 0 && state.tour.length === 0;
  $("notesCount").textContent = state.notes.length ? `· ${state.notes.length}` : "";
  const cov = coverageNow();
  const extra = stops.length ? cov.uncovered : [];
  const beyond = stops.length > 0 && state.tourAt >= stops.length;
  $("tourLabel").textContent = beyond ? "Not covered" : state.tour.length ? "Tour" : "Notes";
  $("tourPos").textContent = beyond
    ? `${state.tourAt - stops.length + 1} / ${extra.length}`
    : stops.length
      ? `${state.tourAt >= 0 ? state.tourAt + 1 : "–"} / ${stops.length}`
      : "";
  $<HTMLButtonElement>("tourPrev").disabled = state.tourAt <= 0;
  $<HTMLButtonElement>("tourNext").disabled = state.tourAt >= stops.length + extra.length - 1;
  $("tourNext").title = state.tourAt >= stops.length - 1 && extra.length ? "Next: changes no note covers (n)" : "Next stop (n)";
  // The numbered list is exactly what n / p step through; notes the tour skips come after it.
  const { stops: entries, others, outdated } = sidebarLists(state.notes, state.tour, fileOrder());
  const item = (opts: { num: string | null; title: Node; meta: string; current: boolean; fresh: boolean; onclick: () => void; note?: Note }) => {
    const cls = ["note-item", opts.current ? "current" : "", opts.fresh ? "fresh" : ""].filter(Boolean).join(" ");
    const btn = h("button", { onclick: opts.onclick });
    if (opts.num !== null) btn.append(h("span", { className: "num", textContent: opts.num }));
    btn.append(opts.title, h("span", { className: "meta", textContent: opts.meta }));
    const badge = opts.note && claimBadge(opts.note);
    if (badge) btn.append(badge);
    if (opts.current) btn.setAttribute("aria-current", "step");
    const li = h("li", { className: cls }, btn);
    if (opts.current || opts.fresh) requestAnimationFrame(() => li.scrollIntoView({ block: "nearest" }));
    return li;
  };
  const noteMeta = (n: Note) => `${n.file} · ${rangeLabel(n.side, n.lines)}${n.author ? ` · ${n.author}` : ""}`;
  $("notes").replaceChildren(
    ...entries.map((e) => {
      const current = e.at === state.tourAt;
      if (e.note)
        return item({ num: String(e.at + 1), title: markdown(h("span", { className: "title" }), noteTitle(e.note)), meta: noteMeta(e.note), current, fresh: e.note.id === state.fresh, onclick: () => tourGo(e.at), note: e.note });
      const s = e.step as Extract<TourStep, { kind: "op" }>;
      return item({ num: String(e.at + 1), title: h("span", { className: "title", textContent: opLabel(s) }), meta: `${s.file} · ${rangeLabel(s.side, s.lines)}`, current, fresh: false, onclick: () => tourGo(e.at) });
    }),
  );
  $("outdatedTitle").hidden = outdated.length === 0;
  $("outdatedNotes").replaceChildren(
    ...outdated.map((n) => {
      const li = item({ num: null, title: markdown(h("span", { className: "title" }), noteTitle(n)), meta: `${noteMeta(n)} · outdated`, current: false, fresh: false, onclick: () => {} });
      li.classList.add("outdated");
      li.querySelector("button")!.disabled = true;
      li.title = "The code this note was about changed; it is kept here";
      li.append(markdown(h("div", { className: "card-body" }), n.body));
      return li;
    }),
  );
  renderCoverage(cov.files, extra, stops.length);
  $("othersTitle").hidden = others.length === 0;
  $("otherNotes").replaceChildren(
    ...others.map((n) =>
      item({ num: null, title: markdown(h("span", { className: "title" }), noteTitle(n)), meta: noteMeta(n), current: n.id === state.activeNote, fresh: n.id === state.fresh, onclick: () => showAnchor(n, n.id), note: n }),
    ),
  );
}

/**
 * The changes no note or tour stop touches, by region, after the tour: `n` past the last stop
 * steps through them. Says so when every change is covered.
 */
function renderCoverage(files: Array<{ file: string; total: number; covered: number }>, extra: UncoveredRegion[], tourLen: number): void {
  const show = tourLen > 0 && files.length > 0;
  const total = files.reduce((n, f) => n + f.total, 0);
  const covered = files.reduce((n, f) => n + f.covered, 0);
  $("uncoveredTitle").hidden = !show;
  $("uncoveredTitle").textContent = extra.length ? "Not covered by notes" : "Coverage";
  const summary = $("coverageSummary");
  summary.hidden = !show;
  summary.textContent = covered === total ? `Every change has a note (${total})` : `${covered} of ${total} changes have a note`;
  // Per file only when it says more than the total does.
  if (show && files.length > 1 && covered < total)
    summary.append(
      ...files.filter((f) => f.covered < f.total).map((f) => h("span", { className: "file-coverage", textContent: `${f.file} · ${f.covered} of ${f.total}` })),
    );
  $("uncovered").replaceChildren(
    ...(show ? extra : []).map((u, i) => {
      const at = tourLen + i;
      const f = state.files.find((m) => m.file.ops.path === u.file);
      const region = f?.regions[u.region];
      const ops = u.ops.slice(0, 3).map((o) => `${o.kind} ${o.side === "before" ? "before " : ""}${o.lines.start === o.lines.end ? `L${o.lines.start}` : `L${o.lines.start}–${o.lines.end}`}`);
      if (u.ops.length > 3) ops.push(`${u.ops.length - 3} more`);
      const current = at === state.tourAt;
      const btn = h("button", { onclick: () => tourGo(at) });
      btn.append(
        h("span", { className: "num", textContent: "·" }),
        h("span", { className: "title", textContent: ops.join(", ") }),
        h("span", { className: "meta", textContent: `${u.file}${region ? ` · ${hunkLabel(region)}` : ""}` }),
      );
      if (current) btn.setAttribute("aria-current", "step");
      const li = h("li", { className: `note-item uncovered${current ? " current" : ""}` }, btn);
      if (current) requestAnimationFrame(() => li.scrollIntoView({ block: "nearest" }));
      return li;
    }),
  );
}

/**
 * What diffeon found about the note's claim: "✓ pure move" when the ops agree, "✗ pure move" when
 * they don't. The tooltip says what the ops show.
 */
function claimBadge(n: Note): HTMLElement | null {
  if (!n.claim || !n.check) return null;
  const ok = n.check.holds;
  return h("span", {
    className: `claim ${ok ? "ok" : "bad"}`,
    textContent: `${ok ? "✓" : "✗"} ${claimLabel(n.claim)}`,
    title: ok ? `Checked against the detected ops: ${n.check.found}` : `The detected ops disagree: ${n.check.found}`,
  });
}

/** "move in review.ts": what an op stop of the tour shows in the sidebar. */
function opLabel(s: Extract<TourStep, { kind: "op" }>): string {
  const ops = state.files.find((f) => f.file.ops.path === s.file)?.file.ops;
  const kind = ops?.ops.find((o) => o.id === s.op)?.kind ?? "change";
  return `${kind} in ${s.file.slice(s.file.lastIndexOf("/") + 1)}`;
}

/** Last inline-card layout, to skip rebuilding while nothing that affects it changed. */
let cardsKey = "";

/** Bottom of the lowest card, in content pixels: the scroll area must reach it. */
let cardsBottom = 0;

/**
 * Note cards in the lane beside the code, level with the row of their first line, stacked so they
 * never overlap. The lane follows the stage's vertical scroll.
 */
function renderCards(path: string): void {
  const layer = $("cards");
  layer.style.transform = `translateY(${-stage.scrollTop}px)`;
  const notes = rowLines ? state.notes.filter((n) => n.file === path && !n.outdated) : [];
  const placed = notes.map((n) => ({ n, row: firstRow(rowLines!, n.side, n.lines) })).filter((p) => p.row >= 0).sort((a, b) => a.row - b.row);
  const key = JSON.stringify([placed.map((p) => [p.n.id, p.row]), state.notesRev, state.activeNote, [...state.collapsed], layer.clientWidth]);
  if (key === cardsKey) return;
  cardsKey = key;
  layer.replaceChildren();
  const cards = placed.map(({ n }) => {
    const collapsed = state.collapsed.has(n.id);
    // An untitled note shows its first line as the title only while collapsed; open, the body says it.
    const title = n.title ?? (collapsed ? noteTitle(n) : null);
    const head = h("button", { className: "card-head", title: collapsed ? "Expand" : "Collapse", onclick: () => toggleCard(n.id) });
    if (title !== null) head.append(markdown(h("span", { className: "title" }), title));
    head.append(h("span", { className: "dim", textContent: `${rangeLabel(n.side, n.lines)}${n.author ? ` · ${n.author}` : ""}` }));
    const badge = claimBadge(n);
    if (badge) head.append(badge);
    head.setAttribute("aria-expanded", String(!collapsed));
    const wrong = n.check?.holds === false;
    const card = h("div", { className: `card${n.id === state.activeNote ? " current" : ""}${wrong ? " claim-wrong" : ""}` }, head);
    // A claim the ops contradict is said in full even on a collapsed card: it changes how to read the note.
    if (wrong) card.append(h("div", { className: "claim-found", textContent: `diffeon sees: ${n.check!.found}` }));
    if (!collapsed) card.append(markdown(h("div", { className: "card-body" }), n.body));
    layer.append(card);
    return card;
  });
  const tops = stackTops(
    placed.map((p, i) => ({ top: THEME.padY + p.row * THEME.lineHeight, height: cards[i]!.offsetHeight })),
    6,
  );
  cards.forEach((c, i) => (c.style.top = `${tops[i]}px`));
  cardsBottom = cards.length ? tops.at(-1)! + cards.at(-1)!.offsetHeight + THEME.padY : 0;
}

function toggleCard(id: string): void {
  if (!state.collapsed.delete(id)) state.collapsed.add(id);
  draw();
}

// ---- events ----

const setView = (v: View) => {
  const c = current();
  if (c && c.region !== null && c.file.view(c.region) !== v) toggleView();
};
$("vMorph").onclick = () => setView("morph");
$("vClassic").onclick = () => setView("classic");
$("lUnified").onclick = () => setLayout("unified");
$("lSplit").onclick = () => setLayout("split");
$("prev").onclick = () => go(state.at - 1, true);
$("next").onclick = () => go(state.at + 1, true);
$("play").onclick = () => setPlaying(!state.playing);
$("comment").onclick = commentOnRegion;
$("send").onclick = sendReview;
$("tourPrev").onclick = () => tourGo(state.tourAt - 1);
$("aboutToggle").onclick = () => setAboutOpen($("aboutToggle").getAttribute("aria-expanded") !== "true");
$("tourNext").onclick = () => tourGo(state.tourAt + 1);
$("summary").addEventListener("input", saveDraft);
for (const el of document.querySelectorAll<HTMLInputElement>('input[name="verdict"]')) el.addEventListener("change", saveDraft);
$<HTMLFormElement>("composer").onsubmit = (e) => {
  e.preventDefault();
  addComment();
};
$("composerCancel").onclick = closeComposer;
$("composerBody").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeComposer();
  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    addComment();
  }
});
canvas.addEventListener("click", (e) => {
  const c = current();
  const p = pickAt(e);
  if (!c || !p) return;
  openComposer(select(state.selection, c.file.file.ops.path, p, e.shiftKey));
});
slider.oninput = () => scrub(Number(slider.value) / 1000);
stage.addEventListener("scroll", draw, { passive: true });
// Scrolling over the lane scrolls the code (the lane itself follows the stage).
$("lane").addEventListener(
  "wheel",
  (e) => {
    if ((e.target as HTMLElement).closest(".card-body")) return;
    stage.scrollBy(e.deltaX, e.deltaY);
    e.preventDefault();
  },
  { passive: false },
);
new ResizeObserver(() => draw()).observe(stage);

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && target !== slider))) return;
  switch (e.key) {
    case "j":
      go(state.at + 1, true);
      break;
    case "k":
      go(state.at - 1, true);
      break;
    case " ":
      setPlaying(!state.playing);
      break;
    case "ArrowRight":
      scrub(state.t + cfg.scrubStep);
      break;
    case "ArrowLeft":
      scrub(state.t - cfg.scrubStep);
      break;
    case "c":
      toggleView();
      break;
    case "s":
      setLayout(state.layout === "unified" ? "split" : "unified");
      break;
    case "m":
      commentOnRegion();
      break;
    case "n":
      tourGo(state.tourAt + 1);
      break;
    case "p":
      tourGo(state.tourAt - 1);
      break;
    case "Escape":
      if (!state.selection) return;
      closeComposer();
      break;
    default:
      return;
  }
  e.preventDefault();
});

connect();
