import { clear, createSurface, resizeSurface } from "../render/canvas.ts";
import { drawSplit, drawUnified, splitSize, unifiedSize } from "../render/classic.ts";
import { drawMorph, morphSize } from "../render/morph.ts";
import { DEFAULT_TIMELINE, frame } from "../timeline/index.ts";
import type { OpKind } from "../types/ops.ts";
import type { ServerMessage } from "../types/session.ts";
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
};

// ---- connection ----

function connect(): void {
  const session = new URLSearchParams(location.search).get("session") ?? "";
  const ws = new WebSocket(`ws://${location.host}/ws?session=${encodeURIComponent(session)}`);
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data)) as ServerMessage;
    if (msg.version !== 1) return status(`unsupported message version ${String(msg.version)}`);
    if (msg.type === "changeset") load(msg);
  };
  ws.onclose = () => status("Disconnected: the diffeon session has ended.");
}

function status(text: string): void {
  document.querySelector(".status")?.remove();
  document.body.append(h("div", { className: "status", role: "status", textContent: text }));
}

function load(msg: ServerMessage): void {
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
  if (c.file.view(i) === "morph") {
    const plan = c.file.plan(i);
    const numbers = plan.numbers ?? {
      before: Array.from({ length: plan.linesBefore }, (_, k) => r.before.start + k),
      after: Array.from({ length: plan.linesAfter }, (_, k) => r.after.start + k),
    };
    const v = { ...scroll, numbers };
    size = morphSize(surface, v, c.file.cols(i), cfg.arc);
    drawMorph(surface, frame(plan, state.t, cfg), v);
  } else {
    const cv = { ...scroll, language: c.file.file.ops.language, tabSize: cfg.tabSize };
    if (state.layout === "unified") {
      const rows = c.file.unified(i);
      size = unifiedSize(surface, rows, cfg.tabSize);
      drawUnified(surface, rows, cv);
    } else {
      const rows = c.file.split(i);
      size = splitSize(surface, rows);
      drawSplit(surface, rows, cv);
    }
  }
  // The sizer gives the scroll area its extent; the canvas only ever covers the viewport.
  sizer.style.width = `${Math.ceil(size.width)}px`;
  sizer.style.height = `${Math.ceil(size.height)}px`;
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
    default:
      return;
  }
  e.preventDefault();
});

connect();
