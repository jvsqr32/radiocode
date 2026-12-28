(() => {
"use strict";
const $ = (s, r = document) => r.querySelector(s);
const MINUS = "\u2212";
const MAX_BYTES = 50 * 1024 * 1024;

/* ------------------------------------------------------------ configuracion */
const DEF = {
  speed: 1, pitch: 0, linked: true, sub: 0, bass: 0, mid: 0, treble: 0, drive: 0, echo: 0, width: 100, gain: 0,
  hp: 20, lp: 20000, fadeIn: 0, fadeOut: 0, trimStart: 0, trimEnd: 0,
  reverse: false, mono: false, comp: false, norm: false, limit: false,
  q: 256, sr: 48000, bits: 16,
};
const OUTPUT_KEYS = ["q", "sr", "bits"];

const STRIPS = [
  { k: "speed", label: "Velocidad", min: .25, max: 4, step: .01, unit: "×", log: true },
  { k: "pitch", label: "Tono", min: -24, max: 24, step: .01, unit: "st" },
  { k: "sub", label: "Sub", min: -12, max: 18, step: .5, unit: "dB" },
  { k: "bass", label: "Graves", min: -12, max: 18, step: .5, unit: "dB" },
  { k: "mid", label: "Medios", min: -12, max: 12, step: .5, unit: "dB" },
  { k: "treble", label: "Agudos", min: -12, max: 12, step: .5, unit: "dB" },
  { k: "drive", label: "Dureza", min: 0, max: 24, step: .5, unit: "dB" },
  { k: "echo", label: "Eco", min: 0, max: 100, step: 1, unit: "%" },
  { k: "width", label: "Ancho", min: 0, max: 200, step: 1, unit: "%" },
  { k: "gain", label: "Ganancia", min: -30, max: 12, step: .5, unit: "dB" },
];
const FINE = [
  { k: "hp", label: "Corte de graves", min: 20, max: 2000, step: 10, fmt: v => v <= 20 ? "Apagado" : v + " Hz" },
  { k: "lp", label: "Corte de agudos", min: 1000, max: 20000, step: 100, fmt: v => v >= 20000 ? "Apagado" : (v / 1000).toFixed(1) + " kHz" },
  { k: "fadeIn", label: "Entrada gradual", min: 0, max: 30, step: .5, fmt: v => v ? v + " s" : "Sin fade" },
  { k: "fadeOut", label: "Salida gradual", min: 0, max: 30, step: .5, fmt: v => v ? v + " s" : "Sin fade" },
  { k: "trimStart", label: "Empezar en", min: 0, max: 480, step: .5, fmt: v => v ? v + " s" : "Inicio" },
  { k: "trimEnd", label: "Terminar en", min: 0, max: 480, step: .5, fmt: v => v ? v + " s" : "Hasta el final" },
];
const PRESETS = [
  { id: "none", name: "Sin efecto", desc: "El audio pasa tal cual a WAV y OGG.", p: {} },
  { id: "bypass", name: "Bypass 2.3×", desc: "Velocidad 2.3× con tono vinculado y −5 dB.", p: { speed: 2.3, gain: -5, limit: true } },
  { id: "duro", name: "Bypass duro", desc: "2.3× con graves, dureza y compresor.", p: { speed: 2.3, gain: -7, bass: 6, sub: 4, drive: 4, comp: true, limit: true } },
  { id: "nuclear", name: "Graves nucleares", desc: "Sub y graves arriba, saturación y compresor.", p: { sub: 9, bass: 9, drive: 5, gain: -5, comp: true, limit: true } },
  { id: "night", name: "Nightcore", desc: "1.3× más rápido y más agudo.", p: { speed: 1.3, treble: 2, limit: true } },
  { id: "slowed", name: "Slowed y reverb", desc: "0.8× lento con eco largo y agudos suaves.", p: { speed: .8, echo: 35, lp: 12000 } },
  { id: "radio", name: "Radio FM", desc: "Banda recortada con los medios al frente.", p: { hp: 300, lp: 4500, mid: 4, drive: 4, comp: true, limit: true } },
  { id: "tunel", name: "Túnel", desc: "Eco profundo, estéreo ancho y agudos cerrados.", p: { echo: 55, lp: 9000, width: 150 } },
  { id: "mono", name: "Mono compacto", desc: "Salida mono con compresor y limitador.", p: { mono: true, bass: 3, comp: true, limit: true } },
];

/* ------------------------------------------------------------------ estado */
let S = { ...DEF };
let activePreset = "none";
let mine = [];
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };
{
  const saved = load("rmc.state", null);
  if (saved && saved.S) { S = { ...DEF, ...saved.S }; activePreset = saved.preset ?? null; }
  mine = load("rmc.mine", []);
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const trimNum = (n, d = 2) => String(+n.toFixed(d));
const sgn = (n, d = 2) => (n < 0 ? MINUS : n > 0 ? "+" : "") + trimNum(Math.abs(n), d);
const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const mib = b => b >= 1048576 ? (b / 1048576).toFixed(1) + " MiB" : Math.round(b / 1024) + " KiB";

function setParam(k, v) {
  S[k] = v;
  if (k === "speed" && S.linked) S.pitch = 12 * Math.log2(v);
  if (k === "linked" && v) S.pitch = 12 * Math.log2(S.speed);
  if (!OUTPUT_KEYS.includes(k)) activePreset = null;
  render(); persist();
}
function applyPreset(p, id) {
  const keep = Object.fromEntries(OUTPUT_KEYS.map(k => [k, S[k]]));
  S = { ...DEF, ...keep, ...p };
  if (S.linked) S.pitch = 12 * Math.log2(S.speed);
  activePreset = id;
  render(); persist();
}
function persist() { store("rmc.state", { S, preset: activePreset }); }

/* ------------------------------------------------------------------- faders */
const faders = {};
function posOf(c, v) { return c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min); }
function valOf(c, p) {
  let v = c.log ? c.min * Math.pow(c.max / c.min, p) : c.min + p * (c.max - c.min);
  v = Math.round(v / c.step) * c.step;
  return clamp(+v.toFixed(4), c.min, c.max);
}
function buildStrips() {
  const box = $("#strips");
  STRIPS.forEach(c => {
    const s = document.createElement("div");
    s.className = "strip";
    s.innerHTML = `<label for="v_${c.k}">${c.label}</label>
      <input id="v_${c.k}" class="val" type="number" step="${c.step}" min="${c.min}" max="${c.max}" inputmode="decimal">
      <span class="unit">${c.unit}</span>
      <div class="fd" role="slider" tabindex="0" aria-label="${c.label}" aria-valuemin="${c.min}" aria-valuemax="${c.max}">
        <div class="rail"></div><div class="ticks"></div><div class="fill"></div><div class="zero"></div><div class="cap"></div>
      </div>`;
    box.appendChild(s);
    const fd = $(".fd", s), fill = $(".fill", s), cap = $(".cap", s), zero = $(".zero", s), inp = $(".val", s);
    const def = DEF[c.k];
    const place = el => { const p = posOf(c, def); el.style.bottom = `calc(6px + ${p} * (100% - 12px))`; };
    place(zero);
    const drag = e => {
      if (fd.getAttribute("aria-disabled") === "true") return;
      const r = fd.getBoundingClientRect();
      const p = clamp(1 - (e.clientY - r.top - 6) / (r.height - 12), 0, 1);
      setParam(c.k, valOf(c, p));
    };
    fd.addEventListener("pointerdown", e => { fd.setPointerCapture(e.pointerId); drag(e); });
    fd.addEventListener("pointermove", e => { if (fd.hasPointerCapture(e.pointerId)) drag(e); });
    fd.addEventListener("dblclick", () => { if (fd.getAttribute("aria-disabled") !== "true") setParam(c.k, def); });
    fd.addEventListener("keydown", e => {
      if (fd.getAttribute("aria-disabled") === "true") return;
      const big = e.shiftKey ? 10 : 1;
      let v = S[c.k];
      if (e.key === "ArrowUp" || e.key === "ArrowRight") v += c.step * big;
      else if (e.key === "ArrowDown" || e.key === "ArrowLeft") v -= c.step * big;
      else if (e.key === "PageUp") v += c.step * 10;
      else if (e.key === "PageDown") v -= c.step * 10;
      else if (e.key === "Home") v = def;
      else return;
      e.preventDefault();
      setParam(c.k, clamp(+v.toFixed(4), c.min, c.max));
    });
    inp.addEventListener("change", () => {
      const v = parseFloat(inp.value);
      if (!Number.isNaN(v)) setParam(c.k, clamp(v, c.min, c.max)); else render();
    });
    faders[c.k] = { c, s, fd, fill, cap, inp };
  });
}
function buildFine() {
  const box = $("#fineSliders");
  FINE.forEach(c => {
    const d = document.createElement("div");
    d.className = "hs";
    d.innerHTML = `<label for="f_${c.k}">${c.label}</label><output id="o_${c.k}"></output>
      <input id="f_${c.k}" type="range" min="${c.min}" max="${c.max}" step="${c.step}">`;
    box.appendChild(d);
    $("input", d).addEventListener("input", e => setParam(c.k, parseFloat(e.target.value)));
  });
}

/* ------------------------------------------------------------------- render */
function render() {
  STRIPS.forEach(c => {
    const f = faders[c.k], v = S[c.k], p = clamp(posOf(c, v), 0, 1);
    f.fill.style.height = `calc(${p} * (100% - 12px))`;
    f.cap.style.bottom = `calc(6px + ${p} * (100% - 12px))`;
    f.fd.setAttribute("aria-valuenow", trimNum(v));
    f.fd.setAttribute("aria-valuetext", `${trimNum(v)} ${c.unit}`);
    if (document.activeElement !== f.inp) f.inp.value = trimNum(v);
    const off = c.k === "pitch" && S.linked;
    f.fd.setAttribute("aria-disabled", off ? "true" : "false");
    f.s.classList.toggle("off", off);
    f.inp.readOnly = off;
  });
  FINE.forEach(c => {
    $("#f_" + c.k).value = S[c.k];
    $("#o_" + c.k).textContent = c.fmt(S[c.k]);
  });
  ["linked", "limit", "comp", "norm", "reverse", "mono"].forEach(k => { $("#" + k).checked = !!S[k]; });
  ["q", "sr", "bits"].forEach(k => { $("#" + k).value = String(S[k]); });

  $("#sSpeed").textContent = trimNum(S.speed) + "×";
  $("#sPitch").textContent = sgn(S.pitch) + " st";
  $("#sGain").textContent = sgn(S.gain, 1) + " dB";
  $("#sBass").textContent = sgn(S.bass, 1) + " dB";
  const lim = $("#sLimit");
  lim.textContent = S.limit ? "Activo" : "Apagado";
  lim.className = S.limit ? "on" : "offc";
  $("#sRb").textContent = trimNum(1 / S.speed, 4);

  document.querySelectorAll(".pad").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.id === activePreset)));
  const pr = PRESETS.find(p => p.id === activePreset);
  $("#presetHint").textContent = pr ? pr.desc : (activePreset && activePreset.startsWith("mine:") ? "Tu preset guardado." : "Mezcla personalizada. Los cambios se aplican a la próxima pista.");
}

/* ------------------------------------------------------------------ presets */
function buildPads() {
  const box = $("#pads");
  PRESETS.forEach(pr => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "pad"; b.dataset.id = pr.id;
    b.innerHTML = `<strong>${pr.name}</strong><span>${pr.desc}</span>`;
    b.addEventListener("click", () => applyPreset(pr.p, pr.id));
    box.appendChild(b);
  });
}
function renderMine() {
  const box = $("#myPresets");
  box.innerHTML = "";
  mine.forEach((m, i) => {
    const c = document.createElement("span");
    c.className = "chip";
    const use = document.createElement("button");
    use.type = "button"; use.className = "use"; use.textContent = m.name;
    use.addEventListener("click", () => { applyPreset(m.p, "mine:" + i); });
    const del = document.createElement("button");
    del.type = "button"; del.textContent = "×"; del.setAttribute("aria-label", "Borrar " + m.name);
    del.addEventListener("click", () => { mine.splice(i, 1); store("rmc.mine", mine); renderMine(); });
    c.append(use, del); box.appendChild(c);
  });
}
$("#saveForm").addEventListener("submit", e => {
  e.preventDefault();
  const name = $("#presetName").value.trim();
  if (!name) { $("#presetName").focus(); return; }
  const p = { ...S }; OUTPUT_KEYS.forEach(k => delete p[k]);
  mine.push({ name, p }); store("rmc.mine", mine);
  $("#presetName").value = "";
  activePreset = "mine:" + (mine.length - 1);
  renderMine(); render(); persist();
});

/* ---------------------------------------------------------------- controles */
["linked", "limit", "comp", "norm", "reverse", "mono"].forEach(k =>
  $("#" + k).addEventListener("change", e => setParam(k, e.target.checked)));
["q", "sr", "bits"].forEach(k =>
  $("#" + k).addEventListener("change", e => setParam(k, parseInt(e.target.value, 10))));
$("#resetMix").addEventListener("click", () => {
  const keep = Object.fromEntries(OUTPUT_KEYS.map(k => [k, S[k]]));
  S = { ...DEF, ...keep }; activePreset = "none"; render(); persist();
});
$("#sRoblox").addEventListener("click", async () => {
  const t = trimNum(1 / S.speed, 4), b = $("#sRoblox");
  try { await navigator.clipboard.writeText(t); } catch { /* sin portapapeles */ }
  b.classList.add("copied"); setTimeout(() => b.classList.remove("copied"), 1400);
});

/* ------------------------------------------------------------------- salud */
async function health() {
  const h = $("#health");
  try {
    const r = await fetch("/api/health", { cache: "no-store" });
    const j = await r.json();
    h.className = "health " + (j.ok ? "ok" : "off");
    h.lastElementChild.textContent = j.ok ? "Servidor conectado" : "Servidor sin ffmpeg";
  } catch {
    h.className = "health off"; h.lastElementChild.textContent = "Sin conexión";
  }
}

/* -------------------------------------------------------------------- cola */
const entries = [];
let seq = 0;
function updateLog() {
  const done = entries.filter(e => e.status === "done").length;
  const work = entries.filter(e => e.status === "work").length;
  $("#count").textContent = entries.length;
  $("#empty").hidden = entries.length > 0;
  $("#logState").textContent = work ? `Procesando ${work}` : done ? `${done} lista${done > 1 ? "s" : ""}` : entries.length ? "Con errores" : "Sin actividad";
}
function handleFiles(list) {
  const files = [...list];
  if (!files.length) return;
  files.forEach(addEntry);
  $("#list").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function addEntry(file) {
  const t = $("#entry").content.firstElementChild.cloneNode(true);
  const e = { id: ++seq, file, el: t, status: "work", url: null, origUrl: URL.createObjectURL(file) };
  entries.push(e);
  $(".name", t).textContent = file.name;
  $("time", t).textContent = new Date().toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  $(".size", t).textContent = mib(file.size);
  $(".x", t).addEventListener("click", () => removeEntry(e));
  $(".redo", t).addEventListener("click", () => start(e));
  $$(".seg button", t).forEach(b => b.addEventListener("click", () => switchSrc(e, b.dataset.src)));
  $(".wave", t).addEventListener("click", ev => {
    const a = $(".listen", t), r = ev.currentTarget.getBoundingClientRect();
    if (a.duration) a.currentTime = ((ev.clientX - r.left) / r.width) * a.duration;
  });
  hookAudio($(".listen", t));
  $("#list").prepend(t);
  updateLog();
  if (file.size > MAX_BYTES) return fail(e, "El archivo supera 50 MiB.");
  start(e);
}
function $$(s, r = document) { return [...r.querySelectorAll(s)]; }
function setState(e, cls, text) {
  e.el.classList.remove("work", "done", "fail"); e.el.classList.add(cls);
  $(".state", e.el).textContent = text;
  e.status = cls === "fail" ? "fail" : cls;
  updateLog();
}
function setBar(e, p) { $(".bar i", e.el).style.width = Math.round(clamp(p, 0, 1) * 100) + "%"; }
function fail(e, msg) {
  setState(e, "fail", "Error");
  $(".bar", e.el).hidden = true; $(".body", e.el).hidden = true;
  const er = $(".error", e.el); er.hidden = false; er.textContent = msg;
  const redo = $(".redo", e.el);
}
function removeEntry(e) {
  e.cancelled = true;
  if (e.xhr) e.xhr.abort();
  clearTimeout(e.timer);
  const a = $(".listen", e.el); a.pause();
  URL.revokeObjectURL(e.origUrl);
  e.el.remove();
  entries.splice(entries.indexOf(e), 1);
  updateLog();
}
function start(e) {
  if (e.file.size > MAX_BYTES) return;
  if (e.xhr) e.xhr.abort();
  clearTimeout(e.timer);
  e.cancelled = false;
  const a = $(".listen", e.el); a.pause();
  e.snap = JSON.parse(JSON.stringify(S));
  $(".error", e.el).hidden = true; $(".body", e.el).hidden = true;
  $(".bar", e.el).hidden = false; setBar(e, 0);
  setState(e, "work", "Subiendo 0%");

  const fd = new FormData();
  fd.append("file", e.file, e.file.name);
  fd.append("params", JSON.stringify(e.snap));
  const x = new XMLHttpRequest();
  e.xhr = x;
  x.open("POST", "/api/convert");
  x.upload.onprogress = ev => {
    if (!ev.lengthComputable) return;
    const f = ev.loaded / ev.total;
    setState(e, "work", `Subiendo ${Math.round(f * 100)}%`); setBar(e, f * 0.2);
  };
  x.onerror = () => fail(e, "No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.");
  x.onload = () => {
    let j = {};
    try { j = JSON.parse(x.responseText); } catch { /* respuesta no JSON */ }
    if (x.status !== 202 || !j.id) return fail(e, j.error || "El servidor rechazó el archivo.");
    e.jobId = j.id; poll(e);
  };
  x.send(fd);
}
async function poll(e) {
  if (e.cancelled) return;
  try {
    const r = await fetch("/api/job/" + e.jobId, { cache: "no-store" });
    const j = await r.json();
    if (!r.ok || j.status === "error") return fail(e, j.error || "Falló la conversión.");
    if (j.status === "done") return finish(e, j);
    setState(e, "work", j.status === "queued" ? "En cola" : `${j.stage} ${Math.round(j.progress * 100)}%`);
    setBar(e, 0.2 + 0.8 * j.progress);
  } catch { /* reintenta en el siguiente ciclo */ }
  e.timer = setTimeout(() => poll(e), 450);
}
function finish(e, j) {
  const r = j.result, t = e.el;
  e.job = j; e.url = { wav: `/media/${e.jobId}/wav`, ogg: `/media/${e.jobId}/ogg` };
  setBar(e, 1);
  setTimeout(() => { $(".bar", t).hidden = true; }, 350);
  setState(e, "done", "Listo");
  $(".body", t).hidden = false;
  const peak = r.peak == null ? "—" : sgn(r.peak, 1) + " dB";
  const chips = $(".data", t); chips.innerHTML = "";
  const add = (html, cls) => { const s = document.createElement("span"); if (cls) s.className = cls; s.innerHTML = html; chips.appendChild(s); return s; };
  add(`Duración <b>${mmss(r.duration)}</b>`);
  add(`Velocidad <b>${trimNum(r.speed)}×</b>`);
  add(`Tono <b>${sgn(r.pitch)} st</b>`);
  add(`Pico <b>${peak}</b>`);
  add(`Medio <b>${r.mean == null ? "—" : sgn(r.mean, 1) + " dB"}</b>`);
  add(`WAV <b>${mib(r.wavBytes)}</b>`);
  add(`OGG <b>${mib(r.oggBytes)}</b>`);
  const rb = add(`Roblox Speed <b>${trimNum(r.robloxSpeed, 4)}</b>`, "rbx");
  rb.title = "Velocidad de reproducción para recuperar el ritmo original. Clic para copiar.";
  rb.tabIndex = 0; rb.setAttribute("role", "button");
  const copy = async () => { try { await navigator.clipboard.writeText(trimNum(r.robloxSpeed, 4)); rb.querySelector("b").textContent = "copiado"; setTimeout(() => rb.querySelector("b").textContent = trimNum(r.robloxSpeed, 4), 1200); } catch { /* sin portapapeles */ } };
  rb.addEventListener("click", copy);
  rb.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); copy(); } });

  $(".outname", t).textContent = `${j.name}_rmc.wav y ${j.name}_rmc.ogg`;
  $(".fmt", t).textContent = `${r.sr / 1000} kHz, ${r.channels === 1 ? "mono" : "estéreo"}, OGG ${e.snap.q} kb/s`;
  const w = $(".wav", t), o = $(".ogg", t);
  w.href = e.url.wav + "?dl=1"; o.href = e.url.ogg + "?dl=1";
  w.download = `${j.name}_rmc.wav`; o.download = `${j.name}_rmc.ogg`;
  const a = $(".listen", t);
  e.src = "out"; $$(".seg button", t).forEach(b => b.classList.toggle("on", b.dataset.src === "out"));
  a.src = e.url.wav;
  e.peaks = r.peaks;
  drawWave(e, 0);
  a.ontimeupdate = () => a.duration && drawWave(e, a.currentTime / a.duration);
}
function switchSrc(e, which) {
  if (!e.url || e.src === which) return;
  const a = $(".listen", e.el);
  const frac = a.duration ? a.currentTime / a.duration : 0, was = !a.paused;
  e.src = which;
  $$(".seg button", e.el).forEach(b => b.classList.toggle("on", b.dataset.src === which));
  a.src = which === "out" ? e.url.wav : e.origUrl;
  a.addEventListener("loadedmetadata", () => { a.currentTime = frac * a.duration; if (was) a.play(); }, { once: true });
}
function drawWave(e, prog) {
  const cv = $(".wave", e.el), g = cv.getContext("2d"), W = cv.width, H = cv.height, P = e.peaks || [];
  g.clearRect(0, 0, W, H);
  const n = P.length, bw = W / n, mid = H / 2, cut = prog * W;
  for (let i = 0; i < n; i++) {
    const h = Math.max(2, P[i] * (H - 10)), x = i * bw;
    g.fillStyle = x < cut ? "#5aa9ff" : "#2c3f78";
    g.fillRect(x + 1, mid - h / 2, Math.max(1, bw - 2), h);
  }
  g.fillStyle = "#fff"; g.fillRect(Math.min(W - 2, cut), 0, 2, H);
}

/* --------------------------------------------------------- drop de archivos */
const drop = $("#drop");
let dragDepth = 0;
const setOver = on => { drop.classList.toggle("over", on); $("#dropTitle").textContent = on ? "Suéltalas para convertir" : "Suelta tus pistas aquí"; };
window.addEventListener("dragenter", ev => { if (ev.dataTransfer?.types?.includes("Files")) { dragDepth++; setOver(true); } });
window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) setOver(false); });
window.addEventListener("dragover", ev => ev.preventDefault());
window.addEventListener("drop", ev => { ev.preventDefault(); dragDepth = 0; setOver(false); if (ev.dataTransfer?.files?.length) handleFiles(ev.dataTransfer.files); });
$("#file").addEventListener("change", ev => { handleFiles(ev.target.files); ev.target.value = ""; });

/* --------------------------------------------- visualizador (hero + audio) */
let ctx = null, analyser = null, bins = null, activeAudio = null;
function hookAudio(a) {
  a.addEventListener("play", () => {
    try {
      if (!ctx) {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        analyser = ctx.createAnalyser(); analyser.fftSize = 512; analyser.smoothingTimeConstant = .78;
        analyser.connect(ctx.destination); bins = new Uint8Array(analyser.frequencyBinCount);
      }
      if (ctx.state === "suspended") ctx.resume();
      if (!a._hooked) { ctx.createMediaElementSource(a).connect(analyser); a._hooked = true; }
      $$(".listen").forEach(o => { if (o !== a) o.pause(); });
      activeAudio = a;
    } catch { activeAudio = null; }
  });
  const stop = () => { if (activeAudio === a) activeAudio = null; };
  a.addEventListener("pause", stop); a.addEventListener("ended", stop);
}
const eq = $("#eq"), eg = eq.getContext("2d");
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
let kick = 0;
function sizeEq() {
  const r = eq.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
  eq.width = Math.round(r.width * d); eq.height = Math.round(r.height * d);
}
new ResizeObserver(sizeEq).observe(eq);
function frame(ts) {
  const W = eq.width, H = eq.height, N = Math.max(24, Math.min(72, Math.round(W / 22)));
  const t = ts / 1000;
  eg.clearRect(0, 0, W, H);
  let live = false;
  if (activeAudio && analyser && !activeAudio.paused) { analyser.getByteFrequencyData(bins); live = true; }
  const gw = W / N;
  let bass = 0;
  for (let i = 0; i < N; i++) {
    let v;
    if (live) {
      const bi = Math.min(bins.length - 1, Math.floor(Math.pow(i / N, 1.7) * bins.length * .75));
      v = bins[bi] / 255;
      if (i < 4) bass += v;
    } else {
      v = .16 + .12 * Math.sin(t * 1.6 + i * .5) + .08 * Math.sin(t * 2.7 - i * .23) + .04 * Math.sin(t * 5 + i);
    }
    const h = Math.max(6, v * H * (live ? .95 : .55));
    const x = i * gw, g = eg.createLinearGradient(0, H - h, 0, H);
    g.addColorStop(0, live ? "#6fb4ff" : "#3a74e8aa"); g.addColorStop(1, "#2b2f9c22");
    eg.fillStyle = g;
    eg.fillRect(x + gw * .16, H - h, gw * .68, h);
  }
  const target = live ? clamp((bass / 4 - .35) * 1.9, 0, 1) : 0;
  kick += (target - kick) * (target > kick ? .55 : .12);
  document.documentElement.style.setProperty("--kick", kick.toFixed(3));
  if (!reduce) requestAnimationFrame(frame);
}

/* -------------------------------------------------------------------- inicio */
buildStrips(); buildFine(); buildPads(); renderMine(); render(); updateLog();
health(); setInterval(health, 20000);
sizeEq(); if (reduce) frame(0); else requestAnimationFrame(frame);
})();
