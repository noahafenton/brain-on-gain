/* Runs any lesson: lessons/<id>.json, built from circuits/<id>/lesson.yaml and circuit.yaml.
   Player depth shows plain-words steps. Engineer depth adds the maths, extra steps, and questions
   the simulator checks. */
{
const $ = (id) => document.getElementById(id), S = self.Sound, C = self.Circuit, K = self.LessonKit, P = self.Progress;
const Y = "#ffe14d", L = "#fff", OLD = "#ff9d94", SOFT = "#ffd9d6";
const RIFFS = { lead: "Lead riff", chords: "Chords" };
const FREQS = Array.from({ length: 120 }, (_, i) => 30 * Math.pow(16000 / 30, i / 119));
const id = new URLSearchParams(location.search).get("lesson") || "guitar-knobs";

let lesson, doc, stock, values, steps = [], step = 0, depth = P.depth();
let riff = "lead", side = "with", real = false;
const answers = {}; // step id -> what happened with its question on this visit

// ---------- the circuit's settings ----------
function stockSettings() {
  const s = {};
  for (const [pid, p] of Object.entries(doc.parts)) {
    if (p.kind === "pot") { s[pid] = p.position; s[pid + ".track"] = p.value; }
    else if (p.kind === "input") s[pid] = 1;
    else if ("value" in p && p.kind !== "opamp" && p.kind !== "diode") s[pid] = p.value;
    if (["transistor", "diode", "triode", "pentode", "rectifier"].includes(p.kind)) s[pid + ".model"] = p.model.name;
  }
  return s;
}
const current = () => steps[step];
function compareSettings() {
  const c = current().compare;
  if (!c || c.bypass) return null;
  return c.stock ? { ...stock } : { ...values, ...c.settings };
}
const hasOther = () => !!current().compare;
const tones = () => { const t = current()?.tone ?? lesson.tone; return t == null ? null : [].concat(t); }; // a steady tone in, in Hz
const toneRiff = () => (tones() ? "tone:" + tones().join(",") : null);
const riffs = () => (tones() ? { [toneRiff()]: tones().length > 1 ? "The two notes" : "Pure tone", ...RIFFS } : RIFFS);
const scope = () => current()?.scope ?? lesson.scope; // circuits run from the wall are watched over time instead
const silent = () => lesson.listen === "none";
const extra = () => ({ input_volts: lesson.input_volts, tone: tones(), scope: scope() });
const env = () => K.env(doc, values, compareSettings(), extra());

// ---------- sound ----------
let ctx, on = false, startAt = 0, live = {}, busy = false;
const loads = {}, result = {}, waiting = {}, lengths = {}, TARGET = -21.5; // the same level as the other pages
// A few workers, each rendering its own slice of the riff at the same time, on a core of its own
const pool = Array.from({ length: Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 2) - 1)) }, () => new Worker("learn-worker.js"));
const everyWorker = (m) => pool.forEach((w) => w.postMessage(m));
pool.forEach((w) => (w.onerror = () => say("The sound engine couldn't start. Reload the page to try again.")));
function say(t) { $("msg").textContent = t; }
async function loadRiff(r) {
  if (r.startsWith("tone:")) { // a steady tone, two seconds of it, a whole number of cycles so it loops cleanly
    const f = r.slice(5).split(",").map(Number), x = new Float32Array(2 * S.RATE);
    for (let i = 0; i < x.length; i++) x[i] = lesson.input_volts * f.reduce((s, h) => s + Math.sin((2 * Math.PI * h * i) / S.RATE), 0);
    const fade = S.RATE / 100; // ease in, so the first play doesn't click
    for (let i = 0; i < fade; i++) x[i] *= i / fade;
    lengths[r] = x.length;
    return everyWorker({ riff: r, samples: x });
  }
  const file = lesson.listen === "distorted" ? `audio/${r}_clip.wav` : `audio/${r}.wav`;
  const f = await fetch(file);
  if (!f.ok) throw Error(f.status);
  const d = new DataView(await f.arrayBuffer()), x = new Float32Array((d.byteLength - 44) / 2);
  let top = 0;
  for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i] = d.getInt16(44 + i * 2, true) / 32768));
  if (lesson.listen === "distorted") for (let i = 0; i < x.length; i++) x[i] *= 2; // stored at 16384 per volt
  else for (let i = 0; i < x.length; i++) x[i] *= lesson.input_volts / top;
  lengths[r] = x.length;
  everyWorker({ riff: r, samples: x });
}
function ask(which) {
  if (silent()) return;
  const by = which === "without" && current().compare?.bypass;
  const p = which === "with" ? { ...values } : compareSettings();
  if (!p && !by) { delete result[which]; delete waiting[which]; return; }
  const key = riff + (by ? "bypass" : JSON.stringify(p));
  if (result[which]?.key === key) { delete waiting[which]; return; }
  waiting[which] = { key, p, by };
  pump();
}
async function pump() {
  if (busy) return;
  const which = waiting.with ? "with" : waiting.without ? "without" : null;
  if (!which) return;
  busy = true;
  const want = riff;
  try { await (loads[want] ??= loadRiff(want)); } catch {
    busy = false; delete loads[want];
    if (on) { stop(); drawPlayer(); }
    return say("The riff couldn't load. Check your connection, then press Play to try again.");
  }
  const job = waiting[which];
  if (!job || riff !== want) { busy = false; return pump(); }
  delete waiting[which];
  const slow = setTimeout(() => say("Updating the sound…"), 400); // the old version keeps playing meanwhile
  const parts = S.slices(lengths[want], pool.length), got = [];
  const idle = job.by ? null : C.idleFor(doc, job.p); // an amp already switched on, if the numbers on the page needed one
  let left = parts.length, withinRails = true;
  parts.forEach((slice, part) => {
    const w = pool[part];
    w.onmessage = ({ data }) => {
      if (data.key !== job.key) return;
      got[data.part] = data.out; withinRails &&= data.withinRails;
      if (--left) return;
      clearTimeout(slow);
      const out = new Float32Array(lengths[want]);
      parts.forEach((p, k) => out.set(got[k], p.from));
      result[which] = { key: job.key, withinRails, ...S.master(out, TARGET) };
      busy = false;
      if (on) { swap(which); mix(); }
      say("");
      pump();
    };
    w.postMessage({ key: job.key, part, slice, settings: job.p, bypass: job.by, riff, idle });
  });
}
// Both versions are matched in loudness. With Real volume on, the louder one plays as usual and the
// other plays at its true difference from it.
function level(which) {
  if (!(which === side || (!result.without && which === "with"))) return 0;
  if (!real || !hasOther() || !result.with || !result.without) return 1;
  return Math.pow(10, (result[which].level - Math.max(result.with.level, result.without.level)) / 20);
}
function swap(which) { // crossfade to a new render without losing our place in the riff
  const r = result[which], t = ctx.currentTime + 0.02, old = live[which];
  const buf = ctx.createBuffer(1, r.audio.length, S.RATE), src = ctx.createBufferSource();
  const env = ctx.createGain(), g = ctx.createGain();
  buf.copyToChannel(r.audio, 0);
  src.buffer = buf; src.loop = true; src.connect(env).connect(g).connect(ctx.destination);
  env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(1, t + 0.03);
  g.gain.value = level(which);
  src.start(t, (((t - startAt) % buf.duration) + buf.duration) % buf.duration);
  live[which] = { src, env, g };
  if (old) fade(old, t);
}
function fade(v, t) { v.env.gain.cancelScheduledValues(t); v.env.gain.setTargetAtTime(0, t, 0.01); v.src.stop(t + 0.08); }
function mix() { if (on) for (const k in live) live[k].g.gain.setTargetAtTime(level(k), ctx.currentTime, 0.008); }
function stop() { on = false; say(""); for (const k in live) fade(live[k], ctx.currentTime); live = {}; }
function play() {
  if (on) { stop(); return drawPlayer(); }
  on = true; drawPlayer();
  if (!result.with?.key.startsWith(riff)) say("Loading the riff…");
  pump();
  if (navigator.audioSession) navigator.audioSession.type = "playback"; // keep sound on when an iPhone is on silent
  if (ctx && ctx.state !== "running" && ctx.state !== "suspended") { ctx.close().catch(() => {}); ctx = null; }
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  const mine = ctx;
  ctx.resume().catch(() => {});
  startAt = ctx.currentTime + 0.02;
  for (const k in result) if (result[k].key.startsWith(riff)) swap(k);
  setTimeout(() => {
    if (!on || ctx !== mine || (ctx.state === "running" && ctx.currentTime > 0)) return;
    stop(); ctx.close().catch(() => {}); ctx = null; drawPlayer();
    say("Your browser is holding the sound back. Check that this tab isn't muted, then press Play again.");
  }, 1500);
}
function update() { // after any change to the circuit or the step
  ask("with"); ask("without");
  if (!hasOther()) { side = "with"; if (live.without) { fade(live.without, ctx.currentTime); delete live.without; } delete result.without; }
  mix(); drawCircuit(); drawCurve(); readout(); drawPlayer();
}

// ---------- drawing the circuit from the lesson's layout ----------
const ln = (d, c = L, w = 2.5, x = "") => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round" ${x}/>`;
const tx = (x, y, s, c = L, a = "middle", z = 14) => `<text x="${x}" y="${y}" fill="${c}" text-anchor="${a}" font-size="${z}">${s}</text>`;
const F = K.FORMAT;
function valueText(pid) {
  const p = doc.parts[pid], v = values[pid];
  if (p.kind === "pot") return `${F.ohms(values[pid + ".track"])}, on ${F.knob(v)}`;
  if (p.kind === "resistor") return v >= K.OPEN ? "out" : F.ohms(v);
  if (p.kind === "capacitor") return F.farads(v);
  if (p.kind === "inductor") return F.henries(v);
  if (p.kind === "transistor") { const m = doc.transistors?.[values[pid + ".model"]] || p.model; return m.short || m.type?.toUpperCase() || ""; }
  if (p.kind === "triode" || p.kind === "pentode" || p.kind === "rectifier") return values[pid + ".model"] || p.model.name; // follows a tube swap
  if (p.kind === "source" && p.value > 9) return F.volts(p.value);
  if (p.kind === "mains") return `${F.volts(v ?? p.value)}, ${p.freq} Hz`;
  if (p.kind === "transformer") return p.model.name;
  return "";
}
function drawCircuit() {
  const d = lesson.drawing, [W, H] = d.size;
  $("circuit").setAttribute("viewBox", `0 0 ${W} ${H}`);
  $("circuit").innerHTML = self.Draw.circuit(d, doc.parts, { values, hot: new Set(current().parts || []), valueText });
}
function drawSpectrum() { // the wave a steady tone comes out as, and its harmonics
  const vol = lesson.input_volts ?? 1, t = tones(), mine = K.spectrum(doc, values, t, vol), other = compareSettings();
  const theirs = other ? K.spectrum(doc, other, t, vol) : null;
  let s = "";
  // the wave: two cycles of the lowest pitch present
  const wx0 = 10, wx1 = 210, wy0 = 18, wy1 = 194, mid = (wy0 + wy1) / 2;
  const big = Math.max(...[mine, theirs].filter(Boolean).flatMap((r) => r.wave.map((v) => Math.abs(v - r.mean)))) || 1;
  const wave = (r) => "M" + r.wave.map((v, i) => `${(wx0 + ((wx1 - wx0) * i) / (r.wave.length - 1)).toFixed(1)} ${(mid - ((v - r.mean) / big) * (mid - wy0)).toFixed(1)}`).join("L");
  s += ln(`M${wx0} ${mid}H${wx1}`, "#ffffff22", 1) + tx((wx0 + wx1) / 2, 222, "The wave, 2 cycles", SOFT, "middle", 12);
  s += tx(wx0, wy0 - 4, `±${F.volts(big)}`, SOFT, "start", 11);
  if (theirs) s += ln(wave(theirs), OLD, 2);
  s += ln(wave(mine), Y, 3);
  // the spectrum: every multiple of the base pitch, in dB below the loudest
  const x0 = 270, x1 = 592, y0 = 12, y1 = 194, lo = -60;
  const n = Math.min(16, Math.round((10 * Math.max(...t)) / mine.base)), w = (x1 - x0) / n;
  const top = Math.max(...mine.amps.slice(1, n + 1)), Yd = (a, t = top) => y0 + ((y1 - y0) * Math.min(-lo, Math.max(0, -20 * Math.log10(a / t)))) / -lo;
  const theirTop = theirs ? Math.max(...theirs.amps.slice(1, n + 1)) : 1; // each setting against its own loudest, so their shapes compare
  const notes = t.map((f) => f / mine.base), labelled = (k) => notes.includes(k) || n <= 10 || (k % 4 === 0 && notes.every((m) => Math.abs(m - k) > 1));
  for (let d = 0; d >= lo; d -= 20) s += ln(`M${x0} ${Yd(top * Math.pow(10, d / 20))}H${x1}`, "#ffffff22", 1) + tx(x0 - 6, Yd(top * Math.pow(10, d / 20)) + 4, d ? d : "0 dB", SOFT, "end", 12);
  for (let k = 1; k <= n; k++) {
    const cx = x0 + w * (k - 0.5), f = k * mine.base;
    if (theirs) { const a = theirs.amps[k]; if (a > theirTop * 1e-3) s += `<rect x="${(cx + w * 0.1).toFixed(1)}" y="${Yd(a, theirTop).toFixed(1)}" width="${(w * 0.3).toFixed(1)}" height="${(y1 - Yd(a, theirTop)).toFixed(1)}" fill="${OLD}"/>`; }
    const a = mine.amps[k];
    if (a > top * 1e-3) s += `<rect x="${(cx - w * 0.3).toFixed(1)}" y="${Yd(a).toFixed(1)}" width="${(w * 0.4).toFixed(1)}" height="${(y1 - Yd(a)).toFixed(1)}" fill="${Y}"/>`;
    const low = k > 1 && labelled(k - 1) && n > 10 && notes.includes(k); // drop a label below its neighbour's when they'd touch
    if (labelled(k)) s += tx(cx, y1 + (low ? 28 : 17), f >= 1000 ? +(f / 1000).toFixed(1) + "k" : f, t.includes(f) ? L : SOFT, "middle", 11);
    if (t.includes(f)) s += `<circle cx="${cx.toFixed(1)}" cy="${y1 + 5}" r="2.5" fill="${L}"/>`;
  }
  s += tx((x0 + x1) / 2, 222, "Harmonics, Hz", SOFT, "middle", 12);
  $("curve").innerHTML = s;
  const [a, b] = current().compare?.labels || ["This setting", ""];
  $("curvecap").innerHTML = `A steady ${t.map((f) => f + " Hz").join(" and ")} going in. Left, the wave that comes out; right, how strong each pitch in it is, in dB below its own loudest. White labels and dots mark the notes going in. <span style="color:${Y}">■</span> ${a}` + (theirs ? ` &nbsp;<span style="color:${OLD}">■</span> ${b}` : "");
}
const TRACE = [Y, "#8fd8ff", "#b9f2a1", "#e2b8ff"]; // one colour per point on the scope
function drawScope() { // the voltage at each point over time, since switching on
  const sc = scope(), W = 600, H = 230, x0 = 52, x1 = W - 12, y0 = 12, y1 = H - 30, [t0, t1] = sc.window ?? [Math.max(0, sc.seconds - 0.05), sc.seconds];
  const mine = K.trace(doc, values, sc, lesson.input_volts), other = compareSettings(), theirs = other ? K.trace(doc, other, sc, lesson.input_volts) : null, rate = mine.rate;
  const a = Math.round(t0 * rate), b = Math.min(mine.n, Math.round(t1 * rate));
  let lo = Infinity, hi = -Infinity;
  for (const r of [mine, theirs].filter(Boolean)) for (const n of sc.show) for (let i = a; i < b; i++) { const v = r.waves[n][i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  if (sc.range) [lo, hi] = sc.range;
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((g) => (hi - lo) / g <= 6) || 1000;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step; if (hi === lo) hi = lo + step;
  const X = (i) => x0 + ((x1 - x0) * (i - a)) / Math.max(1, b - 1 - a), Yv = (v) => y0 + ((y1 - y0) * (hi - v)) / (hi - lo);
  const path = (w) => { // one column of the plot per couple of pixels: its lowest and highest, so the ripple's spikes survive
    const cols = Math.min(b - a, 290), per = (b - a) / cols;
    let d = "";
    for (let c = 0; c < cols; c++) {
      let mn = Infinity, mx = -Infinity;
      for (let i = Math.floor(a + c * per); i < Math.floor(a + (c + 1) * per); i++) { mn = Math.min(mn, w[i]); mx = Math.max(mx, w[i]); }
      const x = X(a + c * per).toFixed(1);
      d += (c ? "L" : "M") + `${x} ${Yv(mx).toFixed(1)}` + (mn !== mx ? `L${x} ${Yv(mn).toFixed(1)}` : "");
    }
    return d;
  };
  let s = "";
  for (let v = lo; v <= hi + 1e-9; v += step) s += ln(`M${x0} ${Yv(v)}H${x1}`, v === 0 ? "#ffffff55" : "#ffffff22", 1) + tx(x0 - 6, Yv(v) + 5, F.volts(v).replace(/^0 m?V$/, "0 V"), SOFT, "end", 12);
  const span = t1 - t0, unit = span >= 1 ? 1 : 0.001, label = (t) => (unit === 1 ? +t.toFixed(2) + " s" : Math.round(t * 1000) + " ms");
  for (let k = 0; k <= 4; k++) { const t = t0 + (span * k) / 4, x = x0 + ((x1 - x0) * k) / 4; s += ln(`M${x} ${y0}V${y1}`, "#ffffff22", 1) + tx(x, y1 + 18, label(t), SOFT, "middle", 12); }
  sc.show.forEach((n, k) => { if (theirs) s += ln(path(theirs.waves[n]), OLD, 2, `stroke-dasharray="5 4"`); });
  sc.show.forEach((n, k) => { s += ln(path(mine.waves[n]), TRACE[k % TRACE.length], k ? 2 : 3); });
  $("curve").innerHTML = s;
  $("curve").setAttribute("aria-label", "The voltage over time at " + sc.show.map((n) => sc.labels?.[n] ?? n).join(", "));
  const name = (n) => sc.labels?.[n] ?? n, [mineLabel, theirLabel] = current().compare?.labels || ["", ""];
  $("curvecap").innerHTML = `The voltage over time${sc.tone ? `, with a steady ${sc.tone} Hz tone going in` : ", from switching on"}, as a scope would show it. ` +
    sc.show.map((n, k) => `<span style="color:${TRACE[k % TRACE.length]}">■</span> ${name(n)}`).join(" &nbsp;") +
    (theirs ? ` &nbsp;<span style="color:${OLD}">┅</span> ${theirLabel}` + (mineLabel ? ` (solid: ${mineLabel})` : "") : "");
}
function drawCurve() {
  if (scope()) return drawScope();
  if (tones()) return drawSpectrum();
  const W = 600, H = 230, x0 = 44, x1 = W - 10, y0 = 12, y1 = H - 30, range = current().curve ?? lesson.curve, lo = range?.min ?? -30, hi = range?.max ?? 10;
  const X = (f) => x0 + (x1 - x0) * Math.log(f / FREQS[0]) / Math.log(FREQS[FREQS.length - 1] / FREQS[0]);
  const Yv = (d) => y0 + (y1 - y0) * (hi - Math.max(lo, Math.min(hi, d))) / (hi - lo);
  const path = (g) => "M" + FREQS.map((f, i) => `${X(f).toFixed(1)} ${Yv(20 * Math.log10(g[i])).toFixed(1)}`).join("L");
  let s = "";
  for (let d = Math.ceil(hi / 10) * 10; d >= lo; d -= 10) s += ln(`M${x0} ${Yv(d)}H${x1}`, "#ffffff22", 1) + tx(x0 - 6, Yv(d) + 5, d ? d : "0 dB", SOFT, "end", 12);
  for (const f of [100, 1000, 10000]) s += ln(`M${X(f)} ${y0}V${y1}`, "#ffffff22", 1) + tx(X(f), y1 + 18, f >= 1000 ? f / 1000 + " kHz" : f + " Hz", SOFT, "middle", 12);
  const other = compareSettings();
  if (current().compare?.bypass) s += ln(`M${x0} ${Yv(0)}H${x1}`, OLD, 2.5);
  else if (other) s += ln(path(C.response(doc, other, FREQS)), OLD, 2.5);
  s += ln(path(C.response(doc, values, FREQS)), Y, 3.5);
  $("curve").innerHTML = s;
  const [a, b] = current().compare?.labels || ["This setting", ""];
  $("curvecap").innerHTML = `How loud each pitch comes out, low notes on the left, high on the right. <span style="color:${Y}">■</span> ${a}` + (hasOther() ? ` &nbsp;<span style="color:${OLD}">■</span> ${b}` : "");
}

// ---------- the panel ----------
function choice(pid) { // buttons that each set several things at once
  const c = lesson.controls[pid], on = (set) => Object.entries(set).every(([k, v]) => values[k] === v);
  return `<div class="ctl"><p class="top"><span>${c.label}</span></p><span class="group" role="group" aria-label="${c.label}">` +
    c.choices.map(([label, set], i) => `<button data-choice="${pid}" data-index="${i}" aria-pressed="${on(set)}">${label}</button>`).join("") + `</span></div>`;
}
function control(pid) {
  if (lesson.controls[pid].choices) return choice(pid);
  const c = lesson.controls[pid], v = values[pid], name = c.label || (doc.parts[pid]?.knob?.label ?? doc.parts[pid]?.name ?? pid), show = (x) => (F[c.show] || F.n)(x * (c.scale ?? 1));
  const pos = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min), dom = pid.replace(".", "-");
  return `<div class="ctl"><label class="top" for="c-${dom}"><span>${name}</span><output id="o-${dom}">${show(v)}</output></label>
    <input type="range" id="c-${dom}" data-id="${pid}" min="0" max="1000" value="${Math.round(pos * 1000)}" aria-valuetext="${show(v)}">
    <div class="ends"><span>${c.low ?? ""}</span><span>${c.high ?? ""}</span></div></div>`;
}
function fill(text) { try { return K.fill(text, env()); } catch (e) { return text; } }
function readout() {
  const el = $("now"), n = current().now;
  if (el && n) el.innerHTML = fill(n);
  document.querySelectorAll("#panel .deep-body").forEach((b) => (b.innerHTML = deepBody(current().deeper[+b.dataset.i]))); // its numbers follow the knobs
}
/* "Dig deeper": the datasheet-level layer, folded away at both depths. A blank line in its text starts a new
   paragraph, and a paragraph starting "= " is a formula, set on its own line. */
const opened = new Set(); // which ones are open, so redrawing the panel doesn't fold them again
function deepBody(d) {
  let h = String(d.text).split("\n").filter((t) => t.trim()).map((t) => (t.startsWith("= ") ? `<p class="eq">${fill(t.slice(2))}</p>` : `<p>${fill(t)}</p>`)).join("");
  if (d.table) h += `<div class="scroll"><table><thead><tr>${d.table.head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
    d.table.rows.map((r) => `<tr>${r.map((c) => `<td>${fill(String(c))}</td>`).join("")}</tr>`).join("") + `</tbody></table></div>`;
  return h;
}
function deeper(s) {
  return (s.deeper || []).map((d, i) => {
    const key = `${s.id}/${i}`, from = d.sources.map((r) => lesson.sources[r]).join("; ");
    return `<details class="box deeper" data-key="${key}"${opened.has(key) ? " open" : ""}><summary><span><span class="tag">Dig deeper:</span> ${d.title}</span></summary>` +
      `<div class="deep-body" data-i="${i}">${deepBody(d)}</div><p class="sources">From: ${from}</p></details>`;
  }).join("");
}
function question(s) {
  const q = s.predict, e = K.env(doc, { ...values, ...(q.set || {}) }, null, extra()), a = answers[s.id];
  let h = `<div class="box predict"><p class="tag">Work it out</p><p>${K.fill(q.ask, e)}</p>`;
  if (a?.right || a?.shown) {
    e.vars.answer = K.calc(q.answer, e); e.vars.check = K.calc(q.check, e);
    h += `<p class="reply">${a.right ? "<b>Right.</b> " : ""}${K.fill(q.explain, e)}</p>`;
  } else {
    h += `<form id="answer" class="answer"><label for="guess" class="visually-hidden">Your answer</label>
      <input id="guess" inputmode="decimal" autocomplete="off" placeholder="${{ hz: "e.g. 1200 Hz", pct: "e.g. 25%", ohms: "e.g. 47k", farads: "e.g. 22n", db: "e.g. -6", n: "a number" }[q.unit]}">
      <button class="go">Check</button></form>`;
    if (a?.tries) h += `<p class="reply">${a.text} <button id="reveal">Show me the answer</button></p>`;
  }
  return h + "</div>";
}
function drawPanel() {
  const s = current(), eng = depth === "engineer";
  let h = `<h1>${s.title}</h1><p class="lead">${fill(s.lead)}</p>`;
  const ctl = (s.controls || []).map(control).join("");
  h += `<div class="box${s.free ? " free" : ""}">${ctl}<p class="${ctl ? "now" : ""}" id="now"></p></div>`;
  if (s.try) h += `<p><span class="tag">Try this:</span> ${fill(s.try)}</p>`;
  for (const part of s.after || []) h += `<h2>${part.title}</h2><p>${fill(part.text)}</p>`;
  if (eng) for (const part of s.engineer || []) h += `<div class="box engineer"><p class="tag">Engineer</p><h2>${part.title}</h2><p>${fill(part.text)}</p></div>`;
  if (eng && s.predict) h += question(s);
  h += deeper(s);
  if (!eng && (s.predict || s.engineer)) h += `<div class="box hook"><p>Want to see where these numbers come from, and work one out yourself? <button id="go-engineer">Switch to Engineer</button></p></div>`;
  if (s.free) h += `<p><button id="reset">Back to stock</button></p>`;
  const last = step === steps.length - 1;
  h += `<div class="next">` + (step ? `<button id="back">Back</button>` : "") +
       (last ? `<a class="go button" id="onward" href="course.html">Back to the course</a>` : `<button id="next" class="go">Next: ${steps[step + 1].nav}</button>`) + `</div>`;
  $("panel").innerHTML = h;
  readout();
  onward();
  if (last) P.finished(lesson.id, depth);
}
function onward() { // on the last step, straight on to the next lesson once the course has loaded
  const a = $("onward"), n = self.CourseNav?.after();
  if (!a || !n || a.dataset.next) return;
  a.dataset.next = "1"; a.href = n.href; a.textContent = `Next lesson: ${n.title}`;
  a.insertAdjacentHTML("afterend", ` <a class="button" href="course.html">Course map</a>`);
}
self.CourseNav?.ready.then(onward, () => {});
function drawSteps() {
  $("steps").innerHTML = steps.map((s, i) => `<button id="s-${s.id}" data-step="${i}"${i === step ? ' aria-current="step"' : ""}>${i + 1}. ${s.nav}</button>`).join("");
  for (const d of ["player", "engineer"]) $("depth-" + d)?.setAttribute("aria-pressed", depth === d);
}
function drawPlayer() {
  $("play").textContent = on ? "Stop" : "Play";
  $("riffs").innerHTML = Object.entries(riffs()).map(([k, n]) => `<button id="riff-${k}" data-riff="${k}" aria-pressed="${k === riff}">${n}</button>`).join("");
  const labels = current().compare?.labels;
  $("ab").hidden = $("realwrap").hidden = !hasOther();
  $("player").hidden = silent(); // nothing to hear: a power supply is watched on the scope instead
  if (labels) $("ab").innerHTML = ["with", "without"].map((k, i) => `<button id="ab-${k}" data-side="${k}" aria-pressed="${side === k}">${labels[i]}</button>`).join("");
  $("real").checked = real;
}
function setRiff(r) { // a different recording (or tone): drop what's playing and render the new one
  if (r === riff) return;
  riff = r;
  if (ctx) for (const k in live) fade(live[k], ctx.currentTime);
  live = {}; delete result.with; delete result.without;
  if (on) say("Loading the riff…");
}
function about(pid) { // what the part does, and where its legs are on the real thing
  const p = doc.parts[pid];
  $("tip").innerHTML = `<b>${p.name}.</b> ${p.why}` + (self.Pins ? self.Pins.explain(p, lesson.drawing.parts[pid]?.unit) : "");
}
function go(i) {
  step = Math.max(0, Math.min(steps.length - 1, i));
  const s = current();
  Object.assign(values, s.set || {});
  if (depth === "engineer" && s.predict?.set) Object.assign(values, s.predict.set); // show the circuit the question is about
  real = !!s.real;
  if (!hasOther()) side = "with";
  if (riff.startsWith("tone:") && riff !== toneRiff()) setRiff(toneRiff() || "lead"); // this step's tone, or back to the riffs
  drawSteps(); drawPanel(); update();
  $("tip").textContent = "Every part here is real. Tap one to read what it does.";
}
function setDepth(d) {
  const at = current()?.id;
  depth = lesson.engineer_only ? "engineer" : d;
  if (!lesson.engineer_only) P.setDepth(d);
  steps = lesson.steps.filter((s) => (s.depth || "both") === "both" || s.depth === d);
  const i = steps.findIndex((s) => s.id === at);
  go(i >= 0 ? i : 0);
}

// ---------- events ----------
document.addEventListener("toggle", (e) => { // remember which "Dig deeper" sections are open
  const k = e.target.dataset?.key;
  if (k) e.target.open ? opened.add(k) : opened.delete(k);
}, true);
document.addEventListener("click", (e) => {
  const t = e.target.closest("button,.part");
  if (!t) return;
  if (t.id === "play") play();
  else if (t.dataset.step) go(+t.dataset.step);
  else if (t.dataset.depth) setDepth(t.dataset.depth);
  else if (t.dataset.choice) { Object.assign(values, lesson.controls[t.dataset.choice].choices[+t.dataset.index][1]); drawPanel(); update(); }
  else if (t.id === "go-engineer") { setDepth("engineer"); $("panel").scrollIntoView({ behavior: "smooth" }); }
  else if (t.dataset.riff) { setRiff(t.dataset.riff); update(); }
  else if (t.dataset.side) { side = t.dataset.side; mix(); drawPlayer(); }
  else if (t.id === "next") { go(step + 1); scrollTo({ top: 0, behavior: "smooth" }); }
  else if (t.id === "back") go(step - 1);
  else if (t.id === "reset") { Object.assign(values, stock); drawPanel(); update(); }
  else if (t.id === "reveal") { answers[current().id].shown = true; drawPanel(); }
  else if (t.classList.contains("part")) about(t.dataset.id);
});
document.addEventListener("submit", (e) => {
  if (e.target.id !== "answer") return;
  e.preventDefault();
  const s = current(), q = s.predict, ev = K.env(doc, { ...values, ...(q.set || {}) }, null, extra()), want = K.calc(q.answer, ev);
  const got = K.readAnswer($("guess").value, q.unit), a = (answers[s.id] ??= { tries: 0 });
  if (got == null) { a.tries = Math.max(a.tries, 1); a.text = "That doesn't look like a number. Try something like the example."; return drawPanel(); }
  a.tries++;
  const off = (got - want) / want;
  if (Math.abs(off) <= (q.within ?? 0.05)) { a.right = true; P.answered(lesson.id, s.id); }
  else if (Math.abs(got * 1000 - want) / want < 0.05 || Math.abs(got / 1000 - want) / want < 0.05) a.text = "Close, but out by a factor of 1,000. Check your units: k means thousand, n means billionth.";
  else a.text = off > 0 ? "Too high. Check each value in the formula." : "Too low. Check each value in the formula.";
  drawPanel();
  $(a.right ? "panel" : "guess")?.focus?.();
});
document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.classList?.contains("part")) { e.preventDefault(); about(e.target.dataset.id); } });
document.addEventListener("input", (e) => {
  if (e.target.id === "real") { real = e.target.checked; return mix(); }
  const pid = e.target.dataset.id;
  if (!pid || e.target.type !== "range") return;
  const c = lesson.controls[pid], u = e.target.value / 1000, show = (x) => (F[c.show] || F.n)(x * (c.scale ?? 1)), dom = pid.replace(".", "-");
  values[pid] = c.log ? c.min * Math.pow(c.max / c.min, u) : c.min + (c.max - c.min) * u;
  $(`o-${dom}`).textContent = show(values[pid]);
  e.target.setAttribute("aria-valuetext", show(values[pid]));
  update();
});
document.addEventListener("visibilitychange", () => { if (on && ctx && !document.hidden && ctx.state !== "running") ctx.resume().catch(() => {}); });

// ---------- start ----------
fetch(`lessons/${encodeURIComponent(id)}.json`).then((r) => { if (!r.ok) throw Error(r.status); return r.json(); }).then((data) => {
  lesson = data; doc = data.circuit;
  stock = stockSettings(); values = { ...stock };
  if (lesson.engineer_only) { // an analysis lesson: the maths is the point, so there's no Player version
    depth = "engineer";
    document.querySelector(".lessonbar .depth").outerHTML = `<span class="tag">An Engineer lesson</span>`;
  }
  document.title = `${lesson.title} · Your Brain on Gain`;
  $("lessontitle").innerHTML = `${lesson.module ? `Module ${lesson.module} · ` : ""}Lesson ${lesson.number}: <b>${lesson.title}</b> · <a href="course.html">Course map</a>` +
    (Object.values(doc.parts).some((p) => p.kind === "mains") ? "" : ` · <a href="editor.html?open=${encodeURIComponent(id)}">Open in the editor</a>`); // the editor can't show a circuit run from the wall yet
  everyWorker({ doc });
  if (lesson.tone != null) riff = "tone:" + [].concat(lesson.tone).join(","); // tone lessons start on the tone
  setDepth(depth);
}).catch(() => { $("lessontitle").textContent = "That lesson couldn't load."; say("Check the link, or go back to the course map."); });
}
