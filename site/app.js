{
const $ = (id) => document.getElementById(id), S = self.Sound, P = self.Pedal, Y = "var(--mine)", MARK = "var(--mark)", L = "var(--draw)", OLD = "var(--other)";
const RIFFS = { lead: { name: "Lead riff", at: 0.9745 }, chords: { name: "Chords", at: 2.75 } };
const VIEW = 0.014; // seconds of wave on screen
const values = { ...P.STOCK };            // what the visitor has dialed in, kept between steps
// The pedal itself, from circuits/tube-screamer/circuit.yaml. Sound and curves wait for it.
let pedal = null;
const pedalReady = fetch("circuits/tube-screamer.json").then((r) => { if (!r.ok) throw Error(r.status); return r.json(); })
  .then((doc) => { pedal = doc; worker.postMessage({ doc }); drawScreens(); readout(); });
const CURVE = Array.from({ length: 81 }, (_, i) => 60 * Math.pow(200, i / 80)), NOTES = [82, 330];
const gain = (p, f) => { // boost of the clipping stage at pitch f (1 until the circuit has loaded)
  if (!pedal) return 1;
  const at = CURVE.indexOf(f);
  return at >= 0 ? P.gains(pedal, p, CURVE)[at] : P.gains(pedal, p, NOTES)[NOTES.indexOf(f)];
};
const fitted = { cg: true, cf: true, tone: true }; // parts can be taken out in the last step
const added = new Set(["signal"]), entered = new Set(), guesses = {};
let step = 0, riff = "lead", side = "with", real = false, fresh = "";

// ---------- what circuit are we talking about? ----------
const now = () => LESSON[step], isAdded = () => now().free || added.has(now().id);
function build(has, v) {
  return { input: v.input, amp: !!has.amp, rf: v.rf, rg: v.rg, cg: has.cg ? v.cg : null, diodes: has.diodes ? v.diodes : "none",
           cf: has.cf ? v.cf : null, tone: has.tone ? v.tone : null };
}
function current() {
  const has = { ...(isAdded() ? now().has : (LESSON[step - 1] || now()).has) };
  if (now().free) for (const k in fitted) if (!fitted[k]) has[k] = false;
  return build(has, values);
}
function other() { // the version to compare against
  if (now().free) return { ...P.STOCK, input: values.input };
  return step && isAdded() ? build(LESSON[step - 1].has, values) : null;
}

// ---------- sound ----------
let ctx, on = false, startAt = 0, length = 1, live = {};
const loads = {}; // one download per riff
const result = {}, waiting = {}; // per side: last finished render, and the newest one queued
let busy = false, seq = 0;
const worker = new Worker("worker.js");
worker.onerror = () => say("The sound engine couldn't start. Reload the page to try again.");
function say(t) { $("msg").textContent = t; }

async function loadRiff(r) {
  const f = await fetch(`audio/${r}.wav`);
  if (!f.ok) throw Error(f.status);
  const d = new DataView(await f.arrayBuffer()), x = new Float32Array((d.byteLength - 44) / 2); // 48 kHz 16-bit mono from build.py
  let top = 0;
  for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i] = d.getInt16(44 + i * 2, true) / 32768));
  for (let i = 0; i < x.length; i++) x[i] /= top;
  let a = Math.round(RIFFS[r].at * S.RATE);
  while (!(x[a] <= 0 && x[a + 1] > 0)) a++;
  RIFFS[r].window = [a, a + Math.round(VIEW * S.RATE)];
  worker.postMessage({ dry: x, riff: r });
}
function ask(which) {
  const p = which === "with" ? current() : other();
  if (!p) { delete result[which]; delete waiting[which]; return; }
  const key = riff + JSON.stringify(p);
  if (result[which]?.key === key) { delete waiting[which]; return; }
  waiting[which] = { key, p };
  pump();
}
async function pump() {
  if (busy) return;
  const which = waiting.with ? "with" : waiting.without ? "without" : null;
  if (!which) return;
  busy = true;
  const want = riff;
  try { await pedalReady; await (loads[want] ??= loadRiff(want)); } catch { 
    busy = false; delete loads[want];
    if (on) { stop(); drawPlayer(); }
    return say("The riff couldn't load. Check your connection, then press Play to try again.");
  }
  const job = waiting[which];
  if (!job || riff !== want) { busy = false; return pump(); }
  delete waiting[which];
  const slow = setTimeout(() => say("Updating the sound…"), 400); // the old version keeps playing meanwhile
  worker.onmessage = ({ data }) => {
    clearTimeout(slow);
    busy = false;
    result[which] = { ...data, p: job.p };
    if (on) { swap(which); mix(); }
    say(""); drawScreens(); readout(); pump();
  };
  worker.postMessage({ key: job.key, seq: ++seq, p: job.p, riff, window: RIFFS[riff].window });
}
// Real volume only applies while there are two versions to compare, which is also when its switch is visible.
const level = (which) => (which === side || !result.without && which === "with" ? (real && other() ? result[which]?.real ?? 1 : 1) : 0);
function swap(which) { // crossfade to a new render without losing our place in the riff
  const r = result[which], t = ctx.currentTime + 0.02, old = live[which];
  const buf = ctx.createBuffer(1, r.audio.length, S.RATE), src = ctx.createBufferSource();
  const env = ctx.createGain(), g = ctx.createGain(); // env only fades in and out, g only sets the volume, so they never fight
  buf.copyToChannel(r.audio, 0);
  length = buf.duration;
  src.buffer = buf; src.loop = true; src.connect(env).connect(g).connect(ctx.destination);
  env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(1, t + 0.03);
  g.gain.value = level(which);
  src.start(t, (((t - startAt) % length) + length) % length);
  live[which] = { src, env, g };
  if (old) fade(old, t);
}
function fade(v, t) { v.env.gain.cancelScheduledValues(t); v.env.gain.setTargetAtTime(0, t, 0.01); v.src.stop(t + 0.08); }
function mix() { if (on) for (const k in live) live[k].g.gain.setTargetAtTime(level(k), ctx.currentTime, 0.008); }
function stop() { on = false; say(""); for (const k in live) fade(live[k], ctx.currentTime); live = {}; }
async function play() {
  if (on) { stop(); return drawPlayer(); }
  on = true; drawPlayer();
  say(result.with?.key.startsWith(riff) ? "" : "Loading the riff…");
  pump(); // picks up where it left off if an earlier download failed
  // iPhones mute web audio when the ring switch is on silent, unless the page says it's playing media.
  if (navigator.audioSession) navigator.audioSession.type = "playback";
  // Start sound inside the click, as browsers require. If an old audio session is stuck, open a new one.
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
function update() { // call after any change to the circuit
  ask("with"); ask("without");
  if (!other()) { side = "with"; if (live.without) { fade(live.without, ctx.currentTime); delete live.without; } }
  mix(); drawCircuit(); readout();
}

// ---------- drawing ----------
const dash = (c) => (c === OLD ? ' stroke-dasharray="7 5"' : ""); // what you're comparing with is always dashed, so it never rests on color alone
const ln = (d, c = L, w = 2.5, x = "") => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round" ${dash(c)}${x}/>`;
const tx = (x, y, s, c = L, a = "middle", z = 17) => `<text x="${x}" y="${y}" fill="${c}" text-anchor="${a}" font-size="${z}" class="lbl">${s}</text>`;
const res = (x, y, c) => ln(`M${x} ${y}l6 -10 12 20 12 -20 12 20 12 -20 6 10`, c);
const dio = (x, y, r, c, led) => { const s = r ? 1 : -1; return `<path d="M${x - 11 * s} ${y - 11}v22l${22 * s} -11z" fill="${c}"/>` + ln(`M${x + 11 * s} ${y - 12}v24`, c, 3) + (led ? ln(`M${x + 2} ${y - 16}l9 -9m0 6v-6h-6`, c, 2) : ""); };

function drawCircuit() {
  const p = current(), n = now(), ghost = !isAdded() ? n.part : "", hot = n.part;
  const names = { signal: "Guitar signal", opamp: "Op amp", rf: "Drive resistor", rg: "Ground resistor", cg: "Bass capacitor", diodes: "Clipping diodes", cf: "Smoothing capacitor", tone: "Tone section" };
  const col = (k) => (hot === k || (hot === "opamp" && (k === "rf" || k === "rg")) ? MARK : L);
  const part = (k, hit, body) => `<g class="part${fresh === k || (fresh === "opamp" && (k === "rf" || k === "rg")) ? " fresh" : ""}" data-part="${k}" tabindex="0" role="button" aria-label="${names[k]}"><rect x="${hit[0]}" y="${hit[1]}" width="${hit[2]}" height="${hit[3]}" fill="transparent"/>${body}</g>`;
  const spot = (x, y, w, h, t) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="none" stroke="${MARK}" stroke-width="2" stroke-dasharray="7 7"/>` + tx(x + w / 2, y + h / 2 + 6, t, MARK, "middle", 15);
  let s = "";
  s += part("signal", [4, 262, 92, 64], ln("M14 300h10l5 -14 8 28 8 -28 8 28 5 -14h14", col("signal"), 3) + tx(14, 338, "Guitar", col("signal"), "start"));
  s += tx(746, p.amp || ghost ? 290 : 330, "Out", L, "end");
  if (!p.amp) {
    s += ghost ? ln("M72 300H290M420 260H740") + spot(290, 200, 130, 124, "Op amp here") : ln("M72 300H740");
  } else {
    const c = col("opamp"), d = p.diodes !== "none";
    s += ln("M72 300H300M240 230H300M410 260H" + (p.tone != null || ghost === "tone" ? "545" : "740"));
    s += part("opamp", [298, 196, 114, 128], ln("M300 200V320L410 260Z", c, 3) + tx(316, 237, "−", c) + tx(316, 306, "+", c) + tx(345, 266, "Op amp", c, "middle", 15));
    s += ln("M340 298V342M328 342h24M333 350h14", "var(--soft)", 2) + tx(360, 352, "9 V battery", "var(--soft)", "start", 14);
    // feedback loop
    const top = d || ghost === "diodes" ? 35 : p.cf || ghost === "cf" ? 120 : 170;
    s += ln(`M240 230V${top}M480 260V${top}`);
    s += part("rf", [244, 156, 232, 38], ln("M240 170H326M386 170H480", col("rf")) + res(326, 170, col("rf")) + tx(400, 191, "Drive " + ohms(p.rf), col("rf"), "start", 15));
    if (p.cf) s += part("cf", [244, 104, 232, 38], ln("M240 120H350M362 120H480M350 107v26M362 107v26", col("cf")) + tx(372, 141, farads(p.cf), col("cf"), "start", 15));
    else if (ghost === "cf") s += spot(290, 102, 140, 36, "Small capacitor here");
    if (d) {
      const k = col("diodes"), led = p.diodes === "led";
      s += part("diodes", [244, 16, 232, 80], ln("M240 35H480M240 75H480", k) + dio(360, 35, 1, k, led) + (p.diodes === "uneven" ? dio(340, 75, 0, k) + dio(380, 75, 0, k) : dio(360, 75, 0, k, led)) + tx(252, 60, DIODE_KINDS[p.diodes][0], k, "start", 15));
    } else if (ghost === "diodes") s += spot(290, 30, 140, 50, "Diodes here");
    else if (n.free || n.id === "clip") s += part("diodes", [244, 16, 232, 60], tx(360, 52, "No diodes", col("diodes"), "middle", 15));
    // path to ground
    s += part("rg", [172, 206, 66, 48], ln("M232 230H240", col("rg")) + res(172, 230, col("rg")) + tx(202, 258, ohms(p.rg), col("rg"), "middle", 15));
    if (p.cg) s += part("cg", [98, 204, 72, 66], ln("M172 230H146M134 230H98M146 214v32M134 214v32", col("cg"), col("cg") === MARK ? 3.5 : 2.5) + tx(140, 266, farads(p.cg), col("cg"), "middle", 15));
    else if (ghost === "cg") s += ln("M172 230H160M108 230H98") + spot(100, 180, 66, 34, "Here");
    else s += ln("M172 230H98");
    s += ln("M98 230H84V244M72 244H96M77 250H91M81 256H87") + tx(84, 206, "Ground", "var(--soft)", "middle", 14);
    if (p.tone != null) {
      const k = col("tone"), a = (-135 + 270 * p.tone) * Math.PI / 180;
      s += ln("M655 260H740") + part("tone", [545, 205, 110, 130], `<rect x="545" y="210" width="110" height="100" rx="8" fill="none" stroke="${k}" stroke-width="2.5"/><circle cx="600" cy="252" r="24" fill="none" stroke="${k}" stroke-width="3"/>` + ln(`M600 252L${600 + 20 * Math.sin(a)} ${252 - 20 * Math.cos(a)}`, k, 4) + tx(600, 301, "Tone", k));
    } else if (ghost === "tone") s += ln("M655 260H740") + spot(545, 210, 110, 100, "Tone here");
  }
  $("circuit").innerHTML = s;
  $("tip").textContent = ghost ? "The dashed box is where the next part goes." : n.free ? "Tap a part to jump to its control." : p.amp ? "The highlighted part is the one you're working on. Tap any part to read about it." : "The circuit so far: a wire from your guitar to the output.";
}

function drawScreens() {
  const a = result.with, b = result.without;
  if (!a) return;
  const svg = $("scope"), W = svg.clientWidth || 500, H = svg.clientHeight || 190, x0 = 46;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  let top = 0;
  for (const r of [a, b]) if (r) for (const v of r.view) top = Math.max(top, Math.abs(v));
  const full = [0.5, 1, 2, 3.5].find((v) => v >= top * 1.05) || Math.ceil(top), mark = full === 3.5 ? 3 : full;
  const y = (v) => H / 2 - (v / full) * (H / 2 - 12);
  const path = (w) => { let d = ""; for (let i = 0; i < w.length; i++) d += (i ? "L" : "M") + (x0 + (i / (w.length - 1)) * (W - x0 - 6)).toFixed(1) + " " + y(w[i]).toFixed(1); return d; };
  let s = "";
  for (const v of [mark, 0, -mark]) s += ln(`M${x0} ${y(v)}H${W - 6}`, "var(--grid)", 1) + tx(x0 - 6, y(v) + 5, (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v) + " V", "var(--soft)", "end", 13);
  if (b) s += ln(path(b.view), OLD, 2);
  svg.innerHTML = s + ln(path(a.view), Y, 3);
  $("scopecap").innerHTML = "The wave coming out, 14 thousandths of a second of it." + (b ? ` <b style="color:${Y}">Solid</b> is ${now().free ? "yours" : "with the new part"}, <span style="color:${OLD};font-weight:700">dashed</span> is ${now().free ? "stock" : "without it"}.` : "");
  const show = now().free || (now().curve && isAdded());
  $("curvebox").hidden = !show;
  if (show) drawCurve();
}
function drawCurve() {
  const svg = $("curve"), W = svg.clientWidth || 400, H = svg.clientHeight || 190, l = 44, bot = H - 24;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const x = (f) => l + (Math.log(f / 60) / Math.log(12000 / 60)) * (W - l - 8), y = (g) => bot - (Math.log(g) / Math.log(600)) * (bot - 10);
  const path = (p) => { let d = ""; for (let i = 0; i <= 80; i++) { const f = 60 * Math.pow(200, i / 80); d += (i ? "L" : "M") + x(f).toFixed(1) + " " + y(gain(p, CURVE[i])).toFixed(1); } return d; };
  let s = "";
  for (const g of [1, 10, 100]) s += ln(`M${l} ${y(g)}H${W - 8}`, "var(--grid)", 1) + tx(l - 6, y(g) + 5, g + "×", "var(--soft)", "end", 13);
  for (const [f, t, a] of [[82, "Low E", "start"], [330, "High E", "middle"], [5000, "Pick attack", "middle"]]) s += ln(`M${x(f)} 10V${bot}`, "var(--grid)", 1, 'stroke-dasharray="3 5"') + tx(x(f) - (a === "start" ? 8 : 0), H - 6, t, "var(--soft)", a, 13);
  const b = other();
  if (b) s += ln(path(b), OLD, 2);
  svg.innerHTML = s + ln(path(current()), Y, 3);
}

// What the real part looks like
const ART = {
  signal: () => ln("M6 50h10l8 -30 14 60 14 -60 14 60 14 -60 8 30h16", MARK, 4),
  opamp: () => `<rect x="20" y="30" width="70" height="40" rx="3" fill="#1b1b1d" stroke="#777"/><circle cx="29" cy="50" r="4" fill="none" stroke="#999"/>` + [28, 45, 62, 79].map((x) => ln(`M${x} 30v-12M${x} 70v12`, "#cfd3d6", 5)).join("") + tx(58, 55, "4558", "#ddd", "middle", 13),
  cg: () => ln("M40 66v24M70 66v24", "#cfd3d6", 3) + `<rect x="24" y="22" width="62" height="46" rx="6" fill="#b8321f"/>` + tx(55, 51, "47n", "#fff", "middle", 15),
  cf: () => ln("M47 60l-6 30M63 60l6 30", "#cfd3d6", 3) + `<circle cx="55" cy="42" r="22" fill="#d98a35"/>` + tx(55, 48, "51", "#3a1c00", "middle", 15),
  diodes: () => ln("M4 34H106M4 70H106", "#cfd3d6", 3) + `<rect x="34" y="25" width="42" height="18" rx="7" fill="#d9722e"/><rect x="62" y="25" width="6" height="18" fill="#1b1b1d"/><rect x="34" y="61" width="42" height="18" rx="7" fill="#d9722e"/><rect x="42" y="61" width="6" height="18" fill="#1b1b1d"/>`,
  tone: () => `<circle cx="55" cy="50" r="34" fill="#1b1b1d" stroke="#777" stroke-width="2"/><circle cx="55" cy="50" r="23" fill="#2c2c30"/>` + ln("M55 46V22", "#fff", 5),
};

function control(k, removable) {
  const c = CONTROLS[k];
  if (c.choices) return `<div class="ctl" id="c-${k}"><div class="top"><span>${c.label}</span></div><div class="kinds" role="group" aria-label="${c.label}">${Object.keys(DIODE_KINDS).map((d) => `<button id="d-${d}" data-diode="${d}" aria-pressed="${values.diodes === d}">${DIODE_KINDS[d][0]}</button>`).join("")}</div></div>`;
  const v = values[k], pos = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min), out = removable && c.off && !fitted[k];
  return `<div class="ctl" id="c-${k}"><label class="top" for="r-${k}"><span>${c.label}</span><output id="o-${k}">${out ? "Removed" : c.show(v)}</output></label>
    <input type="range" id="r-${k}" data-key="${k}" min="0" max="1" step="0.005" value="${pos}" ${out ? "disabled" : ""} aria-valuetext="${c.show(v)}"><div class="ends"><span>${c.low}</span><span>${c.high}</span></div>
    ${removable && c.off ? `<label class="check"><input type="checkbox" id="x-${k}" data-off="${k}" ${out ? "checked" : ""}> ${c.off}</label>` : ""}</div>`;
}
function readout() {
  const box = $("now");
  if (!box || !now().now) return;
  const p = { ...current() }, peak = result.with?.p && result.with.key === riff + JSON.stringify(p) ? result.with.peak : null;
  if (now().id === "clip" && peak == null) return; // wait for the fresh number
  box.innerHTML = `<span class="tag">Right now:</span> ` + now().now({ p, peak, gain: (f) => gain(p, f) });
}

function drawPanel() {
  const n = now();
  let h = `<h1 tabindex="-1" id="title">${n.title}</h1><p class="lead">${n.lead}</p>`;
  if (n.free) {
    h += `<div class="box"><b>Start from a recipe</b>${RECIPES.map((r, i) => `<button class="recipe" id="recipe-${i}" data-recipe="${i}"><b>${r[0]}</b><span>${r[1]}</span></button>`).join("")}</div>`;
    h += `<div class="box free">${["input", "rf", "rg", "cg", "diodes", "cf", "tone"].map((k) => control(k, true)).join("")}</div>`;
    h += `<div class="next"><button id="copy" class="go">Copy my parts list</button><button id="back">Back</button></div><p id="copied" role="status"></p>`;
  } else if (!isAdded()) {
    const g = guesses[n.id];
    h += `<div class="box guess"><b>Take a guess</b><p style="margin:4px 0 0">${n.guess.q}</p>` + n.guess.a.map((a, i) => `<button id="g-${i}" data-guess="${i}" ${g != null ? "disabled" : ""}>${a[0]}</button>`).join("") + (g != null ? `<p class="reply">${n.guess.a[g][2]}</p>` : "") + "</div>";
    h += `<div class="next"><button id="add" class="${g != null ? "go" : ""}">${g != null ? n.add : "Skip the guess, " + n.add.toLowerCase()}</button><button id="back">Back</button></div>`;
  } else {
    const g = guesses[n.id];
    if (g != null && fresh) h += `<p>${n.guess.a[g][1] ? "You called it." : ""} Press play if you haven't, then switch between With and Without.</p>`;
    h += `<div class="box">${control(n.control)}<p class="now" id="now"></p>${n.try ? `<p><span class="tag">Try this:</span> ${n.try}</p>` : ""}</div>`;
    h += n.after.map(([t, p], i) => `<h2>${t}</h2>` + (i ? `<p>${p}</p>` : `<div class="meet"><svg viewBox="0 0 110 100" aria-hidden="true">${ART[n.part]()}</svg><p>${p}</p></div>`)).join("");
    h += `<details><summary>Go deeper</summary><p>${n.deep}</p></details>`;
    h += `<div class="next"><button id="next" class="go">Next: ${LESSON[step + 1].title}</button>${step ? `<button id="back">Back</button>` : ""}</div>`;
  }
  $("panel").innerHTML = h;
  readout();
}
function drawPlayer() {
  $("play").textContent = on ? "Stop" : "Play";
  $("riffs").innerHTML = Object.keys(RIFFS).map((r) => `<button id="riff-${r}" data-riff="${r}" aria-pressed="${r === riff}">${RIFFS[r].name}</button>`).join("");
  $("ab").innerHTML = other() ? [["without", now().free ? "Stock" : "Without"], ["with", now().free ? "Yours" : "With"]].map(([k, t]) => `<button id="ab-${k}" data-side="${k}" aria-pressed="${k === side}">${t}</button>`).join("") : "";
  $("realwrap").hidden = !other();
}
function drawSteps() {
  $("steps").innerHTML = LESSON.map((n, i) => `<button id="s-${n.id}" data-step="${i}" class="${added.has(n.id) && i ? "done" : ""}" ${i === step ? 'aria-current="step"' : ""}>${n.nav}</button>`).join("");
}
function drawAll() { drawSteps(); drawPlayer(); drawPanel(); update(); drawScreens(); }
function go(i, focus) {
  step = i; side = "with"; fresh = "";
  const n = now();
  if (n.set && !entered.has(n.id)) Object.assign(values, n.set);
  entered.add(n.id);
  drawAll();
  if (focus) { $("title").focus({ preventScroll: true }); if (matchMedia("(max-width:860px)").matches) $("title").scrollIntoView({ block: "center" }); }
}

// ---------- input ----------
document.addEventListener("click", (e) => {
  const part = e.target.closest?.(".part");
  if (part) return pick(part.dataset.part);
  const b = e.target.closest?.("button");
  if (!b) return;
  const d = b.dataset, id = b.id;
  if (id === "play") return play();
  if (d.step) return go(+d.step, true);
  if (id === "next") return go(step + 1, true);
  if (id === "back") return go(step - 1, true);
  if (d.guess) { guesses[now().id] = +d.guess; drawPanel(); $("add").focus({ preventScroll: true }); return; }
  if (id === "add") { added.add(now().id); fresh = now().part; drawAll(); $("title").focus({ preventScroll: true }); return; }
  if (d.riff) { if (d.riff !== riff) { riff = d.riff; if (on && !loads[riff]) say("Loading the riff…"); startAt = ctx ? ctx.currentTime + 0.02 : 0; update(); drawPlayer(); } }
  if (d.side) { side = d.side; mix(); drawPlayer(); }
  if (d.diode) { values.diodes = d.diode; document.querySelectorAll("[data-diode]").forEach((x) => x.setAttribute("aria-pressed", x === b)); update(); }
  if (d.recipe) {
    Object.assign(values, { ...P.STOCK, input: values.input }, RECIPES[d.recipe][2]);
    for (const k in fitted) fitted[k] = true;
    side = "with"; drawPanel(); drawPlayer(); update();
  }
  if (id === "copy") copy();
  $(id)?.focus({ preventScroll: true });
});
document.addEventListener("keydown", (e) => {
  const part = e.target.closest?.(".part");
  if (part && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pick(part.dataset.part); }
});
document.addEventListener("input", (e) => {
  const k = e.target.dataset?.key;
  if (!k) return;
  const c = CONTROLS[k], t = +e.target.value;
  values[k] = c.log ? c.min * Math.pow(c.max / c.min, t) : c.min + t * (c.max - c.min);
  $("o-" + k).textContent = c.show(values[k]);
  e.target.setAttribute("aria-valuetext", c.show(values[k]));
  update(); if (!$("curvebox").hidden) drawCurve();
});
document.addEventListener("change", (e) => {
  if (e.target.id === "real") { real = e.target.checked; mix(); }
  const k = e.target.dataset?.off;
  if (k) { fitted[k] = !e.target.checked; drawPanel(); update(); drawCurve(); $("x-" + k).focus({ preventScroll: true }); }
});
function pick(k) {
  if (now().free) { const key = k === "opamp" ? "rf" : k === "signal" ? "input" : k; $("c-" + key)?.scrollIntoView({ block: "center" }); ($("r-" + key) || $("d-" + values.diodes))?.focus({ preventScroll: true }); return; }
  go(LESSON.findIndex((n) => n.part === (k === "rf" || k === "rg" ? "opamp" : k)), true);
}
async function copy() {
  const p = current(), list = ["My overdrive, from Your Brain on Gain", "Op amp: 4558 type, on a 9 V battery",
    `Drive resistor (total): ${ohms(p.rf)}`, `Ground resistor: ${ohms(p.rg)}`, `Bass capacitor: ${p.cg ? farads(p.cg) : "none, plain wire"}`,
    `Clipping diodes: ${DIODE_KINDS[p.diodes][0]}`, `Smoothing capacitor: ${p.cf ? farads(p.cf) : "none"}`, `Tone: ${p.tone == null ? "none" : CONTROLS.tone.show(p.tone)}`].join("\n");
  try { await navigator.clipboard.writeText(list); $("copied").textContent = "Copied. These are exact values, so round to the nearest part you can buy."; }
  catch { $("copied").textContent = list.replace(/\n/g, ". "); }
}

// A phone call or a switch to another app can pause the sound. Pick it back up on return.
document.addEventListener("visibilitychange", () => { if (on && ctx && !document.hidden && ctx.state !== "running") ctx.resume().catch(() => {}); });
const built = new Date($("built").dateTime); // show the build time in the visitor's own time zone
if (!isNaN(built)) $("built").textContent = built.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
new ResizeObserver(drawScreens).observe($("scope"));
go(0);
}
