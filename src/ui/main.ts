import { clear, createSurface, resizeSurface } from "../render/canvas.ts";
import { drawSplit, drawUnified, splitSize, unifiedSize } from "../render/classic.ts";
import { drawMorph, morphSize } from "../render/morph.ts";
import { DEFAULT_TIMELINE, frame } from "../timeline/index.ts";
import { THEME, rgba } from "../render/theme.ts";
import type { ReviewComment, ReviewDraft, Verdict } from "../types/comments.ts";
import type { OpKind } from "../types/ops.ts";
import type { ChangesetMessage, SendReviewMessage, ServerMessage } from "../types/session.ts";
import { lineLabel, opFor, pickMorph, pickSplit, pickUnified, regionSelection, select, sortComments, type LinePick, type Selection } from "./comments.ts";
import { FileModel, hunkLabel, stops, type Stop, type View } from "./model.ts";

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
};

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
        return load(msg);
      case "waiting":
        return setWaiting(msg.agents);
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
  state.files = msg.files.map((f) => new FileModel(f));
  state.stops = stops(state.files);
  $("source").textContent = `${msg.source.before} → ${msg.source.after}`;
  let del = 0;
  let ins = 0;
  for (const f of msg.files) {
    del += f.ops.summary.changedLines.deleted;
    ins += f.ops.summary.changedLines.inserted;
  }
  $("totals").textContent = `${msg.files.length} file${msg.files.length === 1 ? "" : "s"} · ${state.stops.filter((s) => s.region >= 0).length} regions · −${del} +${ins} lines really changed`;
  restoreDraft();
  go(0, true);
}

// ---- navigation ----

const current = () => {
  const s = state.stops[state.at];
  if (!s) return null;
  const file = state.files[s.file]!;
  return { s, file, region: s.region >= 0 ? s.region : null };
};

function go(at: number, autoplay: boolean): void {
  if (!state.stops.length) {
    renderAll();
    return;
  }
  state.at = Math.max(0, Math.min(state.stops.length - 1, at));
  setPlaying(false);
  state.t = 0;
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
  const note = $("note");
  note.hidden = true;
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
      const why = reason === "added-removed" ? "only adds or removes lines; nothing moves" : "is mostly rewritten";
      note.hidden = false;
      note.textContent =
        c.file.view(c.region) === "classic"
          ? `Shown as a classic diff: this region ${why}, so motion would not help. Press c for the morph.`
          : `This region ${why}; press c for the classic diff.`;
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
  if (!c || c.region === null) {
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
    const numbers = plan.numbers ?? {
      before: Array.from({ length: plan.linesBefore }, (_, k) => r.before.start + k),
      after: Array.from({ length: plan.linesAfter }, (_, k) => r.after.start + k),
    };
    const v = { ...scroll, numbers };
    size = morphSize(surface, v, c.file.cols(i), cfg.arc);
    drawMorph(surface, frame(plan, state.t, cfg), v);
    rowCount = Math.max(numbers.before.length, numbers.after.length);
    picker = (row) => pickMorph(numbers, row, state.t);
  } else {
    const cv = { ...scroll, language: c.file.file.ops.language, tabSize: cfg.tabSize };
    if (state.layout === "unified") {
      const rows = c.file.unified(i);
      size = unifiedSize(surface, rows, cfg.tabSize);
      drawUnified(surface, rows, cv);
      rowCount = rows.length;
      picker = (row) => pickUnified(rows, row);
    } else {
      const rows = c.file.split(i);
      size = splitSize(surface, rows);
      drawSplit(surface, rows, cv);
      rowCount = rows.length;
      picker = (row, right) => pickSplit(rows, row, right);
    }
  }
  drawMarks(c.file.file.ops.path, rowCount, state.layout === "split" && c.file.view(i) === "classic");
  // The sizer gives the scroll area its extent; the canvas only ever covers the viewport.
  sizer.style.width = `${Math.ceil(size.width)}px`;
  sizer.style.height = `${Math.ceil(size.height)}px`;
}

// ---- comments ----

/** Maps a canvas row (and, in split view, which half) to a file line; set by draw(). */
let picker: ((row: number, right: boolean) => LinePick | null) | null = null;

/** Highlights the selection and marks lines that have comments, over the drawn rows. */
function drawMarks(path: string, rows: number, split: boolean): void {
  if (!picker) return;
  const { ctx } = surface;
  const LH = THEME.lineHeight;
  const first = Math.max(0, Math.floor((stage.scrollTop - THEME.padY) / LH));
  const last = Math.min(rows, Math.ceil((stage.scrollTop - THEME.padY + surface.height) / LH));
  const half = Math.floor(surface.width / 2);
  const sel = state.selection?.file === path ? state.selection : null;
  const mine = state.comments.filter((c) => c.file === path);
  ctx.globalAlpha = 1;
  for (let row = first; row < last; row++) {
    const y = THEME.padY + row * LH - stage.scrollTop;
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
  state.selection = sel;
  $("composer").hidden = false;
  const f = state.files.find((m) => m.file.ops.path === sel.file);
  const op = f ? opFor(f.file.ops, sel) : undefined;
  $("composerTarget").textContent = `${sel.file} · ${lineLabel(sel)}${op ? ` · ${op}` : ""}`;
  $<HTMLTextAreaElement>("composerBody").focus();
  draw();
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
  const op = f ? opFor(f.file.ops, sel) : undefined;
  if (op) c.op = op;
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
    const jump = h("button", { textContent: `${c.file} · ${lineLabel(c)}`, title: "Show these lines", onclick: () => showComment(c) });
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
    list.append(h("li", { className: "comment" }, h("div", { className: "at" }, jump, del), h("div", { className: "body", textContent: c.body })));
  });
  $("count").textContent = state.comments.length ? `· ${state.comments.length}` : "";
  $("noComments").hidden = state.comments.length > 0;
  $<HTMLButtonElement>("send").disabled = !state.connected || state.files.length === 0;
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
    const paths = new Set(state.files.map((m) => m.file.ops.path));
    state.comments = d.comments.filter((c) => paths.has(c.file));
    $<HTMLTextAreaElement>("summary").value = d.summary;
    setVerdict(d.verdict);
  } catch {
    // A corrupt draft is dropped.
  }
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
