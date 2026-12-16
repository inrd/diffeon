import { clear, createSurface, resizeSurface } from "../render/canvas.ts";
import { drawSplit, drawUnified, splitSize, splitWrapWidth, unifiedSize, unifiedWrapWidth, wrapSplit, wrapUnified, type SplitRow, type UnifiedRow } from "../render/classic.ts";
import { drawMorph, morphSize } from "../render/morph.ts";
import { DEFAULT_TIMELINE, frame, type RegionAnchor } from "../timeline/index.ts";
import { cssVariables, DEFAULT_PALETTE, PALETTES, paletteById, THEME, rgba, usePalette, type Palette } from "../render/theme.ts";
import type { ReviewAction, ReviewComment, ReviewDraft, Side, Verdict } from "../types/comments.ts";
import type { Note, TourStep } from "../types/notes.ts";
import type { OpKind } from "../types/ops.ts";
import type { ChangesetMessage, FocusMessage, NotesMessage, SendReviewMessage, ServerMessage } from "../types/session.ts";
import { carrier, type Carry as Carry } from "../engine/anchors.ts";
import { hasReview, reviewMarkdown } from "./review-markdown.ts";
import { carryComments, checkComments, lineLabel, noteFor, opFor, pickMorph, pickSplit, pickUnified, regionSelection, select, sortComments, type LinePick, type Selection } from "./comments.ts";
import { anchorKey, carryRegion, FileModel, hunkLabel, type View } from "./model.ts";
import { placeOf, sequence, stepAt, stepKey, stepLabel, type SequenceFile, type Step } from "./sequence.ts";
import {
  claimLabel,
  coverage,
  firstRow,
  morphRowLines,
  rangeLabel,
  regionFor,
  sidebarLists,
  splitRowLines,
  stackTops,
  unifiedRowLines,
  type RowLines,
  type UncoveredRegion,
} from "./notes.ts";
import type { LineRange } from "../types/ops.ts";
import { blockMarkdown, inlineMarkdown, summaryLine, type Block, type Inline } from "./markdown.ts";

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

/** The colour theme (SOL-220): one palette for the canvas and the CSS variables. Kept across visits. */
let palette = paletteById(localStorage.getItem("diffeon.theme")) ?? DEFAULT_PALETTE;
applyPalette();

function applyPalette(): void {
  usePalette(palette);
  const root = document.documentElement.style;
  root.colorScheme = palette.scheme;
  for (const [k, v] of Object.entries(cssVariables(palette))) root.setProperty(k, v);
  $("themeButton").title = `Theme: ${palette.label} (t for the next one)`;
  for (const b of $("themes").querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.id === palette.id));
}

function nextPalette(): Palette {
  return PALETTES[(PALETTES.indexOf(palette) + 1) % PALETTES.length]!;
}

/** Canvas colours are read at draw time; the panels follow the CSS variables on their own. */
function setPalette(p: Palette): void {
  palette = p;
  localStorage.setItem("diffeon.theme", p.id);
  applyPalette();
  draw();
}

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const stage = $("stage");
const sizer = $("sizer");
const canvas = $<HTMLCanvasElement>("canvas");
const slider = $<HTMLInputElement>("t");
const surface = createSurface(canvas);

const state = {
  files: [] as FileModel[],
  /** What is on screen: a file and its region (-1: the file has nothing to morph). */
  view: null as { file: number; region: number } | null,
  /** The one way through the change (SOL-219): what j/k and n/p step through. */
  seq: [] as Step[],
  /** Position in `seq`; -1 before the first step. */
  at: -1,
  /** The view is step `at`. False after browsing somewhere no step shows: the counter says "–". */
  onStep: false,
  t: 0,
  playing: false,
  last: 0,
  layout: "unified" as "unified" | "split",
  /** Classic views break long lines instead of scrolling sideways (SOL-217). Kept across visits. */
  wrap: localStorage.getItem("diffeon.wrap") === "1",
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
  /** The human unfolded the file list while a tour folds it. */
  filesOpen: false,
  reviewOpen: false,
  /** What was compared, for the copied review's heading. */
  source: { before: "", after: "" },
  /** A `diffeon wait` has called this session: "Commit & close" makes sense (SOL-222). */
  agentSeen: false,
  agents: 0,
  /** The action of the review last sent ("Commit & close"), for the sent message. */
  lastAction: undefined as ReviewAction | undefined,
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
        return setWaiting(msg.agents, msg.agentSeen === true);
      case "notes":
        return setNotes(msg);
      case "focus":
        return focusOn(msg);
      case "sent":
        return sent(msg.sentAt, msg.delivered);
      case "rejected":
        $("sendState").textContent = `Not sent: ${msg.reason}`;
        renderReview();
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
  rebuildSequence();
  renderHeader(msg);
  restoreDraft();
  // Until the notes arrive this is every region in file order. If the agent gave a tour, the notes
  // message that follows opens it on its first stop.
  if (state.seq.length) step(0);
  else renderAll();
}

function renderHeader(msg: ChangesetMessage): void {
  const time = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const src = $("source");
  src.textContent = `${msg.source.before} → ${msg.source.after}`;
  state.source = msg.source;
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
  const regions = state.files.reduce((n, f) => n + f.regions.length, 0);
  $("totals").textContent = `${msg.files.length} file${msg.files.length === 1 ? "" : "s"} · ${regions} regions · −${del} +${ins} lines really changed`;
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
  let view: { file: number; region: number } | null = null;
  let same = false;
  if (was) {
    const path = was.file.file.ops.path;
    const fi = byPath.get(path);
    if (fi !== undefined) {
      const nf = state.files[fi]!;
      let nk = was.region === null ? -1 : carryRegion(path, was.file.regions[was.region]!, nf.regions, carry);
      same = nk >= 0 || (was.region === null && nf.regions.length === 0);
      if (!same && was.region !== null && nf.regions.length) {
        const r = was.file.regions[was.region]!;
        nk = regionFor(nf.regions, "after", r.after.end >= r.after.start ? r.after : { start: r.after.start, end: r.after.start });
      }
      view = { file: fi, region: nf.regions.length ? Math.max(0, nk) : -1 };
    }
  }
  if (!view && state.files.length) {
    const fi = Math.min(was?.fi ?? 0, state.files.length - 1);
    view = { file: fi, region: state.files[fi]!.regions.length ? 0 : -1 };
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
  rebuildSequence(view);
  renderHeader(msg);
  if (same) {
    state.view = view;
    // Keep t and playback; frames are a pure function of t, so a running tick just draws the new plan.
    renderAll();
  } else {
    const mark = state.mark;
    show(view, false);
    state.mark = mark;
    renderAll();
  }
}

// ---- navigation ----

const current = () => {
  const v = state.view;
  const file = v ? state.files[v.file] : undefined;
  if (!v || !file) return null;
  return { fi: v.file, file, region: v.region >= 0 ? v.region : null };
};

const seqFiles = (): SequenceFile[] => state.files.map((f) => ({ path: f.file.ops.path, regions: f.regions }));
const fileIndex = (path: string) => state.files.findIndex((f) => f.file.ops.path === path);
/** The sequence is the agent's tour (and what it leaves out), not the default walk through every region. */
const touring = () => state.seq[0]?.kind === "tour";

/**
 * Rebuilds the sequence after files or notes changed. The counter stays on the same step when it
 * still exists, else on the step that shows the same region (`view`: where the view is about to be).
 */
function rebuildSequence(view = state.view): void {
  const was = state.onStep ? state.seq[state.at] : undefined;
  state.seq = sequence(seqFiles(), state.notes, state.tour, uncovered());
  let at = was ? state.seq.findIndex((s) => stepKey(s) === stepKey(was)) : -1;
  if (at < 0 && was && view) {
    const f = state.files[view.file];
    if (f) at = stepAt(state.seq, seqFiles(), state.notes, f.file.ops.path, view.region);
  }
  if (at >= 0) state.at = at;
  else {
    state.onStep = false;
    state.at = Math.min(state.at, state.seq.length - 1);
  }
}

/** Shows step `at` of the sequence: its region, and the lines it points at. */
function step(at: number): void {
  if (!state.seq.length) return;
  at = Math.max(0, Math.min(state.seq.length - 1, at));
  const p = placeOf(state.seq[at]!, seqFiles(), state.notes);
  const fi = p ? fileIndex(p.file) : -1;
  if (!p || fi < 0) return;
  state.at = at;
  state.onStep = true;
  state.tourAuto = false;
  if (p.anchor) showAnchor({ file: p.file, ...p.anchor }, p.note);
  else show({ file: fi, region: p.region }, true);
}

/**
 * Where next / prev go, or null past either end: there they do nothing (as their disabled buttons
 * say), rather than show the first or last step again and replay its morph.
 */
const nextAt = (): number | null => (state.at + 1 < state.seq.length ? state.at + 1 : null);
/** Back one step; after browsing off the sequence, back to the step you left. */
const prevAt = (): number | null => {
  const at = state.onStep ? state.at - 1 : state.at;
  return at >= 0 ? at : null;
};
const next = () => {
  const at = nextAt();
  if (at !== null) step(at);
};
const prev = () => {
  const at = prevAt();
  if (at !== null) step(at);
};

/**
 * Browsing to a region outside the sequence's order (file list, comments, notes, focus): the
 * counter moves to the step that shows it, or says "–" when none does; j/k then go on from the step
 * you left.
 */
function sync(file: number, region: number): void {
  const f = state.files[file];
  const k = f ? stepAt(state.seq, seqFiles(), state.notes, f.file.ops.path, region) : -1;
  if (k >= 0) {
    state.at = k;
    state.onStep = true;
    state.tourAuto = false;
  } else state.onStep = false;
}

/** Shows a region (or a file with none), from the top, at t = 0. */
function show(view: { file: number; region: number } | null, autoplay: boolean): void {
  state.view = view;
  state.mark = null;
  state.activeNote = null;
  state.t = 0;
  setPlaying(false);
  stage.scrollTo(0, 0);
  renderAll();
  const c = current();
  if (autoplay && c && c.region !== null && c.file.view(c.region) === "morph" && !reducedMotion.matches) setPlaying(true);
}

/** Browses to a region of a file (its first, when `region` is left out). */
function jump(file: number, region?: number, autoplay = true): void {
  const f = state.files[file];
  if (!f) return;
  const r = f.regions.length ? Math.max(0, Math.min(f.regions.length - 1, region ?? 0)) : -1;
  sync(file, r);
  show({ file, region: r }, autoplay);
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

function setWrap(on: boolean): void {
  state.wrap = on;
  localStorage.setItem("diffeon.wrap", on ? "1" : "0");
  if (on) stage.scrollLeft = 0;
  renderAll();
}

/** The classic rows of a region as drawn: wrapped to the stage's width in wrap mode. */
let wrapCache: { src: unknown; width: number; rows: unknown } | null = null;
function wrapped<R>(src: R[], width: number, wrap: (rows: R[], width: number, tab: number) => R[]): R[] {
  if (wrapCache?.src !== src || wrapCache.width !== width) wrapCache = { src, width, rows: wrap(src, width, cfg.tabSize) };
  return wrapCache.rows as R[];
}
function unifiedOf(f: FileModel, i: number): UnifiedRow[] {
  const rows = f.unified(i);
  return state.wrap ? wrapped(rows, unifiedWrapWidth(surface, rows), wrapUnified) : rows;
}
function splitOf(f: FileModel, i: number): SplitRow[] {
  const rows = f.split(i);
  return state.wrap ? wrapped(rows, splitWrapWidth(surface, rows), wrapSplit) : rows;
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
  playLabel(p);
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
  playLabel(false);
}

function playLabel(playing: boolean): void {
  const [text, label] = playing ? ["❚❚", "Pause"] : state.t >= 1 ? ["↺", "Replay"] : ["▶", "Play"];
  const b = $("play");
  b.textContent = text;
  b.title = `${label} (Space)`;
  b.setAttribute("aria-label", label);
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
  // With a tour, its stops name the files: the list folds to one line until opened.
  const folds = touring();
  const open = !folds || state.filesOpen;
  $("filesToggle").hidden = !folds;
  $("filesToggle").setAttribute("aria-expanded", String(open));
  $("filesCount").textContent = `· ${state.files.length}`;
  $("filesHint").textContent = open ? "Hide" : "Show";
  $("filesNav").hidden = !open;
  // Folded it takes one line; opened next to a tour, the two share the room.
  $("filesPanel").classList.toggle("touring", folds);
  $("filesPanel").classList.toggle("folded", !open);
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
    const isCur = c?.fi === i;
    const btn = h("button", { onclick: () => jump(i) }, name, chips);
    const li = h("li", { className: `file${isCur ? " current" : ""}` }, btn);
    if (isCur && f.regions.length > 1) {
      const regions = h("ul", { className: "regions" });
      f.regions.forEach((r, k) => {
        const b = h("button", { textContent: hunkLabel(r), onclick: () => jump(i, k) });
        b.setAttribute("aria-current", String(c.region === k));
        regions.append(h("li", {}, b));
      });
      li.append(regions);
    }
    list.append(li);
    if (isCur && open) li.scrollIntoView({ block: "nearest" });
  });
}

function renderBar(): void {
  const c = current();
  const pressed = (id: string, on: boolean) => $(id).setAttribute("aria-pressed", String(on));
  // One counter for the whole sequence; "–" after browsing somewhere no step shows.
  const n = state.seq.length;
  const here = state.onStep ? state.seq[state.at] : undefined;
  $<HTMLButtonElement>("prev").disabled = prevAt() === null;
  $<HTMLButtonElement>("next").disabled = nextAt() === null;
  $("posLabel").textContent = stepLabel(here);
  $("posNum").textContent = n ? `${here ? state.at + 1 : "–"} / ${n}` : "";
  const after = state.seq[state.at + 1];
  $("next").title = after?.kind === "uncovered" && here?.kind === "tour" ? "Next: changes no note covers (j / n)" : "Next (j / n)";
  if (!c) {
    $("player").hidden = true;
    $("layoutTabs").hidden = true;
    $<HTMLButtonElement>("viewToggle").disabled = true;
    $<HTMLButtonElement>("comment").disabled = true;
    $("path").textContent = state.files.length ? "" : "No changes";
    $("hunk").textContent = "";
    return;
  }
  const o = c.file.file.ops;
  $("path").textContent = o.oldPath ? `${o.oldPath} → ${o.path}` : o.path;
  // The view toggle names the view it switches to; why a region is classic by default is its tooltip.
  const view = c.region === null ? null : c.file.view(c.region);
  const toggle = $<HTMLButtonElement>("viewToggle");
  toggle.disabled = view === null;
  toggle.textContent = view === "classic" ? "Morph" : "Classic";
  toggle.title = view === "classic" ? "Show the morph (c)" : "Show the classic diff (c)";
  if (c.region === null) {
    $("hunk").textContent = "";
  } else {
    const r = c.file.regions[c.region]!;
    $("hunk").textContent = c.file.whole
      ? `whole file · ${o.before.lines} → ${o.after.lines} lines`
      : `${hunkLabel(r)} · region ${c.region + 1} of ${c.file.regions.length}`;
    const reason = c.file.classicReason(c.region);
    if (reason && view === "classic" && !c.file.override.has(c.region)) {
      const why = { "added-removed": "only adds or removes lines", renamed: "only renames identifiers", rewritten: "is mostly rewritten" }[reason];
      toggle.title = `Classic by default: this region ${why}. Show the morph (c)`;
    }
  }
  pressed("lUnified", state.layout === "unified");
  pressed("lSplit", state.layout === "split");
  pressed("wrap", state.wrap);
  // Play and scrub only for the morph; unified/split only for the classic view, in the same place.
  $("player").hidden = view !== "morph";
  $("layoutTabs").hidden = view !== "classic";
  $("wrapTabs").hidden = view !== "classic";
  $<HTMLButtonElement>("comment").disabled = c.region === null;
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
    const cv = { ...scroll, language: c.file.file.ops.language, tabSize: cfg.tabSize, tokens: c.file.lineTokens };
    if (state.layout === "unified") {
      const rows = unifiedOf(c.file, i);
      size = unifiedSize(surface, rows, cfg.tabSize, state.wrap);
      drawUnified(surface, rows, cv);
      rowCount = rows.length;
      picker = (row) => pickUnified(rows, row);
      rowLines = unifiedRowLines(rows);
    } else {
      const rows = splitOf(c.file, i);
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
  jump(fi, k, false);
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
  // Folded, the review is its header ("Review · Approve · 2 comments") and the two send buttons.
  const n = state.comments.length;
  const v = verdict();
  const parts = [v === "approve" ? "Approve" : v === "changes_requested" ? "Changes requested" : "", n ? `${n} comment${n === 1 ? "" : "s"}` : ""].filter(Boolean);
  $("count").textContent = parts.length ? `· ${parts.join(" · ")}` : "";
  $("reviewBody").hidden = !state.reviewOpen;
  $("reviewToggle").setAttribute("aria-expanded", String(state.reviewOpen));
  $("reviewHint").textContent = state.reviewOpen ? "Hide" : "Open";
  $("noComments").hidden = n > 0;
  // An empty changeset (watch mode: everything reverted) can still have comments to send.
  $<HTMLButtonElement>("send").disabled = !state.connected || (state.files.length === 0 && state.comments.length === 0);
  // "Commit & close" approves as is: line comments or "Request changes" would make it ambiguous.
  const commit = $<HTMLButtonElement>("commit");
  const blocker =
    state.files.length === 0
      ? "Nothing to commit"
      : v === "changes_requested"
        ? "You are requesting changes: use Send"
        : n > 0
          ? "Your line comments ask for something: use Send, or delete them to commit as is"
          : "";
  commit.disabled = !state.connected || blocker !== "";
  // Run by hand, nobody would commit: the button waits for an agent to show up (SOL-222).
  commit.hidden = !state.agentSeen;
  updateCopy();
  commit.title = blocker || "Approve, and have the agent commit the change and close this session. The overall comment is sent along (e.g. how to word the commit message).";
}

/** Copy needs something to copy; the overall comment changes it without a re-render. */
function updateCopy(): void {
  $<HTMLButtonElement>("copy").disabled = !hasReview({ verdict: verdict(), summary: $<HTMLTextAreaElement>("summary").value, comments: state.comments });
}

function setWaiting(agents: number, agentSeen: boolean): void {
  state.agents = agents;
  if (agentSeen !== state.agentSeen) {
    state.agentSeen = agentSeen;
    renderReview();
  }
  const el = $("sendState");
  if ((el.dataset.kind === "sent" || el.dataset.kind === "copied") && agents === 0) return;
  showWaiting();
}

function showWaiting(): void {
  const el = $("sendState");
  el.dataset.kind = "waiting";
  el.classList.toggle("waiting", state.agents > 0);
  el.textContent =
    state.agents > 0
      ? "An agent is waiting for your review."
      : state.agentSeen
        ? ""
        : "No agent is listening: Send keeps your review for the next `diffeon wait`, or copy it as Markdown.";
}

/** "Copy as Markdown": the draft as it is, for an agent's chat or a PR. The draft is kept. */
async function copyReview(): Promise<void> {
  const text = reviewMarkdown({
    source: state.source,
    verdict: verdict(),
    summary: $<HTMLTextAreaElement>("summary").value,
    comments: state.comments,
    lines: (file, side) => {
      const f = state.files[fileIndex(file)];
      return f ? (side === "before" ? f.beforeLines : f.afterLines) : undefined;
    },
    noteTitle: (id) => {
      const n = state.notes.find((x) => x.id === id);
      return n ? noteTitle(n) : undefined;
    },
  });
  const el = $("sendState");
  el.classList.remove("waiting");
  try {
    await navigator.clipboard.writeText(text);
    el.dataset.kind = "copied";
    el.textContent = "Review copied as Markdown. It stays here until you send or clear it.";
  } catch {
    el.dataset.kind = "copied";
    el.textContent = "Could not copy: the browser refused clipboard access.";
  }
}

/**
 * "Send", or "Commit & close" (`commit`): the same review, approved, with `action: "commit"`. The
 * session stays up: the agent stops it once its `diffeon wait` has the review.
 */
function sendReview(commit = false): void {
  if (!state.ws || !state.connected) return;
  const summary = $<HTMLTextAreaElement>("summary").value;
  const review: ReviewDraft = commit
    ? { verdict: "approve", summary, comments: [], action: "commit" }
    : { verdict: verdict(), summary, comments: state.comments };
  const msg: SendReviewMessage = { version: 1, type: "review", review };
  $<HTMLButtonElement>("send").disabled = true;
  $<HTMLButtonElement>("commit").disabled = true;
  state.lastAction = review.action;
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
  const what = state.lastAction === "commit" ? "Commit & close sent" : "Sent";
  const then = state.lastAction === "commit" ? " It will commit and close this session." : "";
  el.textContent = delivered ? `${what} to the agent at ${time}.${then}` : `${what} at ${time}; the agent gets it on its next \`diffeon wait\`.${then}`;
  // Commit & close is done with this tab once the agent has the review. Browsers only let a page
  // close a tab that a script or a link opened it in (as `diffeon` does), with no history before
  // it; otherwise this does nothing, so the message says to close it by hand.
  if (state.lastAction === "commit" && delivered) {
    el.textContent += " You can close this tab.";
    window.close();
  }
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
  if (was) {
    const nf = state.files[was.fi]!;
    const nk = was.region === null ? -1 : carryRegion(nf.file.ops.path, was.file.regions[was.region]!, nf.regions, keep);
    state.view = { file: was.fi, region: nf.regions.length ? Math.max(0, nk) : -1 };
  }
  rebuildSequence();
  renderAll();
}

function setNotes(msg: NotesMessage): void {
  state.notes = msg.notes;
  state.tour = msg.tour;
  renderAbout(msg.title, msg.description);
  state.notesRev++;
  reanchor();
  rebuildSequence();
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
  if (first && touring()) {
    step(0);
    state.tourAuto = true;
  }
  renderAll();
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
  $("aboutBody").replaceChildren();
  markdownBlocks($("aboutBody"), description ?? "");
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
  const morph = k >= 0 && f.view(k) === "morph";
  // After-side anchors play the morph to its end, where they are; before-side ones stay at t = 0.
  show({ file: fi, region: k }, morph && a.side === "after");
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
  return firstRow(state.layout === "unified" ? unifiedRowLines(unifiedOf(f, i)) : splitRowLines(splitOf(f, i)), side, lines);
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

/** Shows a note from the sidebar or the lane, off the sequence unless a step shows its region. */
function showNote(n: Note): void {
  const fi = fileIndex(n.file);
  if (fi < 0) return;
  sync(fi, regionFor(state.files[fi]!.regions, n.side, n.lines));
  showAnchor(n, n.id);
}

function focusOn(m: FocusMessage): void {
  // Focus replaces the tour's automatic opening: the human hasn't seen stop 1 yet, so `n` shows it.
  const restart = state.tourAuto;
  const fi = fileIndex(m.file);
  if (fi < 0) return;
  if (m.line !== undefined) {
    const a = { file: m.file, side: m.side, lines: { start: m.line, end: m.line } };
    state.focused.push(a);
    reanchor();
    sync(fi, regionFor(state.files[fi]!.regions, a.side, a.lines));
    showAnchor(a);
  } else jump(fi);
  if (restart) {
    state.tourAuto = false;
    state.at = -1;
    state.onStep = false;
    renderBar();
    renderNotes();
  }
}

/**
 * Appends `text` as inline markdown (titles): DOM nodes only, no HTML is ever parsed. The text of
 * strong, em and links is parsed again (each pass drops delimiters, so it ends); inside a link,
 * links stay text: a bare URL's text is the URL itself.
 */
function markdown(el: HTMLElement, text: string, links = true): HTMLElement {
  el.append(...inlineMarkdown(text).map((t) => inlineNode(t, links)));
  return el;
}

function inlineNode(t: Inline, links: boolean): Node | string {
  switch (t.kind) {
    case "text":
      return t.text;
    case "code":
      return h("code", { textContent: t.text });
    case "link":
      if (!links) return t.text;
      // A link opens a tab of its own; the click must not also toggle or select the card around it.
      return markdown(h("a", { href: t.href, target: "_blank", rel: "noopener noreferrer", onclick: (e) => e.stopPropagation() }), t.text, false);
    default:
      return markdown(h(t.kind, {}), t.text, links);
  }
}

/** Appends `text` as markdown blocks (note bodies, the description). */
function markdownBlocks(el: HTMLElement, text: string): HTMLElement {
  el.classList.add("md");
  el.append(...blockMarkdown(text).map(blockNode));
  return el;
}

function blockNode(b: Block): HTMLElement {
  switch (b.kind) {
    case "p":
      return markdown(h("p", {}), b.text);
    case "heading":
      return markdown(h(`h${Math.min(6, b.level + 2)}` as "h3" | "h4" | "h5" | "h6", {}), b.text);
    case "code":
      return h("pre", {}, h("code", { textContent: b.text }));
    case "quote":
      return h("blockquote", {}, ...b.blocks.map(blockNode));
    case "list": {
      const items = b.items.map((item) => h("li", {}, ...item.map(blockNode)));
      return b.ordered ? h("ol", { start: b.start }, ...items) : h("ul", {}, ...items);
    }
  }
}

const noteTitle = (n: Note) => n.title ?? summaryLine(n.body).slice(0, 80);

function renderNotes(): void {
  const panel = $("notesPanel");
  // The lane is there whenever the session has notes, so the code width doesn't jump between regions.
  $("lane").hidden = state.notes.length === 0;
  panel.hidden = state.notes.length === 0 && state.tour.length === 0;
  const { stops: entries, others, outdated } = sidebarLists(state.notes, state.tour, fileOrder());
  const tour = touring();
  panel.classList.toggle("touring", tour);
  $("notesTitle").firstChild!.textContent = tour ? "Tour " : "Agent notes ";
  $("notesCount").textContent = tour ? `· ${entries.length} stop${entries.length === 1 ? "" : "s"}` : state.notes.length ? `· ${state.notes.length}` : "";
  const cov = coverageNow();
  const extra = tour ? cov.uncovered : [];
  // The numbered list is the start of the sequence; its numbers are the counter's.
  const isCurrent = (at: number) => state.onStep && state.at === at;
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
      const current = isCurrent(e.at);
      if (e.note)
        return item({ num: String(e.at + 1), title: markdown(h("span", { className: "title" }), noteTitle(e.note)), meta: noteMeta(e.note), current, fresh: e.note.id === state.fresh, onclick: () => step(e.at), note: e.note });
      const s = e.step as Extract<TourStep, { kind: "op" }>;
      return item({ num: String(e.at + 1), title: h("span", { className: "title", textContent: opLabel(s) }), meta: `${s.file} · ${rangeLabel(s.side, s.lines)}`, current, fresh: false, onclick: () => step(e.at) });
    }),
  );
  $("outdatedTitle").hidden = outdated.length === 0;
  $("outdatedNotes").replaceChildren(
    ...outdated.map((n) => {
      const li = item({ num: null, title: markdown(h("span", { className: "title" }), noteTitle(n)), meta: `${noteMeta(n)} · outdated`, current: false, fresh: false, onclick: () => {} });
      li.classList.add("outdated");
      li.querySelector("button")!.disabled = true;
      li.title = "The code this note was about changed; it is kept here";
      li.append(markdownBlocks(h("div", { className: "card-body" }), n.body));
      return li;
    }),
  );
  renderCoverage(cov.files, extra, tour ? entries.length : 0);
  $("othersTitle").hidden = others.length === 0;
  $("otherNotes").replaceChildren(
    ...others.map((n) =>
      item({ num: null, title: markdown(h("span", { className: "title" }), noteTitle(n)), meta: noteMeta(n), current: n.id === state.activeNote, fresh: n.id === state.fresh, onclick: () => showNote(n), note: n }),
    ),
  );
}

/**
 * The changes no note or tour stop touches, by region, after the tour: the steps past the last stop
 * go through them, numbered on from it. Says so when every change is covered.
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
      const current = state.onStep && state.at === at;
      const btn = h("button", { onclick: () => step(at) });
      btn.append(
        h("span", { className: "num", textContent: String(at + 1) }),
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
    if (!collapsed) card.append(markdownBlocks(h("div", { className: "card-body" }), n.body));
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

$("viewToggle").onclick = toggleView;
$("lUnified").onclick = () => setLayout("unified");
$("lSplit").onclick = () => setLayout("split");
$("wrap").onclick = () => setWrap(!state.wrap);
$("prev").onclick = prev;
$("next").onclick = next;
$("play").onclick = () => setPlaying(!state.playing);
$("comment").onclick = commentOnRegion;
$("send").onclick = () => sendReview();
$("commit").onclick = () => sendReview(true);
$("copy").onclick = () => void copyReview();
$("aboutToggle").onclick = () => setAboutOpen($("aboutToggle").getAttribute("aria-expanded") !== "true");
$("filesToggle").onclick = () => {
  state.filesOpen = !state.filesOpen;
  renderSidebar();
};
$("reviewToggle").onclick = () => {
  state.reviewOpen = !state.reviewOpen;
  renderReview();
};
$("keysButton").onclick = () => toggleKeys();
$("themeButton").onclick = () => toggleThemes();
document.addEventListener("pointerdown", (e) => {
  if (!$("themes").hidden && !(e.target as Element).closest(".head-tools")) toggleThemes(false);
});
$("keys").onclick = (e) => {
  if (e.target === $("keys")) toggleKeys(false);
};
$("summary").addEventListener("input", () => {
  saveDraft();
  updateCopy();
});
for (const el of document.querySelectorAll<HTMLInputElement>('input[name="verdict"]'))
  el.addEventListener("change", () => {
    saveDraft();
    renderReview();
  });

/** The theme picker: one entry per palette, with its own colours as a swatch. */
function buildThemes(): void {
  const menu = $("themes");
  for (const p of PALETTES) {
    const swatch = h("span", { className: "swatch" });
    swatch.style.background = p.panel;
    for (const c of [p.ink, p.sky, p.pink, p.mint, p.vio]) {
      const dot = h("i");
      dot.style.background = c;
      swatch.append(dot);
    }
    const b = h("button", { type: "button" }, swatch, p.label);
    b.dataset.id = p.id;
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(p === palette));
    b.onclick = () => {
      setPalette(p);
      toggleThemes(false);
    };
    menu.append(b);
  }
}
buildThemes();

function toggleThemes(open = $("themes").hidden): void {
  $("themes").hidden = !open;
  $("themeButton").setAttribute("aria-expanded", String(open));
  if (open) $("themes").querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  else if ($("themes").contains(document.activeElement)) $("themeButton").focus();
}

/** Arrow keys move through the picker, Esc closes it; other keys are left alone while it is open. */
function themesKey(e: KeyboardEvent): void {
  const items = [...$("themes").querySelectorAll<HTMLButtonElement>("button")];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "Escape" || e.key === "Tab") toggleThemes(false);
  else if (e.key === "ArrowDown") items[(i + 1) % items.length]!.focus();
  else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length]!.focus();
  else return;
  if (e.key !== "Tab") e.preventDefault();
}

/** The keyboard help, on `?` (the keys used to be a footer on the sidebar). */
function toggleKeys(open = $("keys").hidden): void {
  $("keys").hidden = !open;
  if (open) $("keysButton").blur();
}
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
  if (!$("themes").hidden) return themesKey(e);
  if (!$("keys").hidden) {
    if (e.key === "Escape" || e.key === "?") {
      toggleKeys(false);
      e.preventDefault();
    }
    return;
  }
  switch (e.key) {
    case "j":
    case "n":
      next();
      break;
    case "k":
    case "p":
      prev();
      break;
    case "?":
      toggleKeys(true);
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
    case "w":
      if (current()?.region == null) return;
      setWrap(!state.wrap);
      break;
    case "t":
      setPalette(nextPalette());
      break;
    case "m":
      commentOnRegion();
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
