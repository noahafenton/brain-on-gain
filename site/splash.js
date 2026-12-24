/* The front page's tone knob: circuits/tone-knob, solved in the browser while the riff plays. */
{
const $ = (id) => document.getElementById(id), S = self.Sound, C = self.Circuit, K = self.LessonKit, F = K.FORMAT;
const Y = "var(--mine)", MARK = "var(--mark)", L = "var(--draw)", OLD = "var(--other)", SOFT = "var(--soft)";
const FREQS = Array.from({ length: 120 }, (_, i) => 30 * Math.pow(16000 / 30, i / 119));
const worker = new Worker("learn-worker.js");
let doc, pos = 1, ctx = null, on = false, startAt = 0, live = null, loaded = null, busy = false, again = false, heard = null;

// ---------- drawing ----------
const dash = (c) => (c === OLD ? ' stroke-dasharray="7 5"' : ""); // what you're comparing with is always dashed, so it never rests on color alone
const ln = (d, c = L, w = 2.5) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"${dash(c)}/>`;
const tx = (x, y, s, c = L, a = "middle", z = 15) => `<text x="${x}" y="${y}" fill="${c}" text-anchor="${a}" font-size="${z}">${s}</text>`;
const zig = (x1, y1, x2, y2) => { // a resistor between two points, horizontal or vertical
  const n = 6, pts = [];
  for (let i = 0; i <= n; i++) {
    const t = 0.2 + (0.6 * i) / n, s = i === 0 || i === n ? 0 : i % 2 ? 7 : -7;
    pts.push(y1 === y2 ? `${x1 + (x2 - x1) * t} ${y1 + s}` : `${x1 + s} ${y1 + (y2 - y1) * t}`);
  }
  return `M${x1} ${y1}L${y1 === y2 ? `${x1 + (x2 - x1) * 0.2} ${y1}` : `${x1} ${y1 + (y2 - y1) * 0.2}`}L${pts.join("L")}L${x2} ${y2}`;
};
const ground = (x, y) => ln(`M${x} ${y}v6M${x - 14} ${y + 6}h28M${x - 9} ${y + 12}h18M${x - 4} ${y + 18}h8`);
const cap = (x, y) => ln(`M${x} ${y}V${y + 20}`) + ln(`M${x - 16} ${y + 20}H${x + 16}M${x - 16} ${y + 30}H${x + 16}`, L, 3) + ln(`M${x} ${y + 30}V${y + 50}`) + ground(x, y + 50);
function drawCircuit() {
  const P = doc.parts;
  let s = `<rect x="58" y="34" width="166" height="80" rx="10" fill="none" stroke="var(--outline)" stroke-dasharray="5 5"/>` + tx(66, 28, "Pickup", SOFT, "start", 13);
  s += `<circle cx="40" cy="160" r="20" fill="none" stroke="${L}" stroke-width="2"/>` + ln("M30 160c4 -10 8 -10 10 0s6 10 10 0", L, 2);
  s += ln("M40 140V70H74") + ln("M40 180V196") + ground(40, 196) + tx(40, 234, "Strings", SOFT);
  s += ln("M74 70h6" + [0, 1, 2, 3].map(() => "a8 8 0 0 1 16 0").join("") + "h6") + tx(116, 100, `Coil, ${F.henries(P.PUL.value)}`, SOFT, "middle", 12);
  s += ln(zig(150, 70, 214, 70)) + tx(184, 50, F.ohms(P.PUR.value), SOFT, "middle", 12);
  s += ln("M214 70H460") + `<circle cx="260" cy="70" r="4" fill="${L}"/><circle cx="410" cy="70" r="4" fill="${L}"/>`;
  s += ln(zig(260, 70, 260, 140), MARK, 3) + ln("M238 128L282 82", MARK, 2.5) + `<path d="M282 82l-11 2l7 7z" fill="${MARK}"/>`;
  s += tx(292, 98, "Tone knob", MARK, "start") + tx(292, 117, `${F.ohms(Math.max(1, P.TONE.value * C.taper("audio", pos)))}, on ${F.knob(pos)}`, MARK, "start", 13);
  s += cap(260, 140) + tx(292, 170, `Capacitor, ${F.farads(P.CT.value)}`, SOFT, "start", 13);
  s += cap(410, 90) + tx(430, 122, "Cable", SOFT, "start", 13);
  s += `<rect x="460" y="40" width="80" height="60" rx="8" fill="none" stroke="${L}" stroke-width="2"/>` + tx(500, 76, "Amp");
  $("circuit").innerHTML = s;
}
function drawCurve() {
  const W = 600, H = 220, x0 = 44, x1 = W - 10, y0 = 12, y1 = H - 30, lo = -40, hi = 10;
  const X = (f) => x0 + ((x1 - x0) * Math.log(f / FREQS[0])) / Math.log(FREQS[FREQS.length - 1] / FREQS[0]);
  const Yv = (d) => y0 + ((y1 - y0) * (hi - Math.max(lo, Math.min(hi, d)))) / (hi - lo);
  const path = (g) => "M" + FREQS.map((f, i) => `${X(f).toFixed(1)} ${Yv(20 * Math.log10(g[i])).toFixed(1)}`).join("L");
  let s = "";
  for (let d = hi; d >= lo; d -= 10) s += ln(`M${x0} ${Yv(d)}H${x1}`, "var(--grid)", 1) + tx(x0 - 6, Yv(d) + 5, d ? d : "0 dB", SOFT, "end", 12);
  for (const f of [100, 1000, 10000]) s += ln(`M${X(f)} ${y0}V${y1}`, "var(--grid)", 1) + tx(X(f), y1 + 18, f >= 1000 ? f / 1000 + " kHz" : f + " Hz", SOFT, "middle", 12);
  s += ln(path(C.response(doc, { TONE: 1 }, FREQS)), OLD, 2.5) + ln(path(C.response(doc, { TONE: pos }, FREQS)), Y, 3.5);
  $("curve").innerHTML = s;
}
function readout() {
  const e = K.env(doc, { TONE: pos }), g = e.funcs.gain(5000), peak = e.funcs.peak(), lift = e.funcs.peakgain();
  $("now").innerHTML = pos < 0.05
    ? `On 0, the treble is gone, ${F.db(g)} at 5 kHz, leaving a hollow peak around ${F.hz(peak)}: the "woman tone" on a lot of classic blues and rock records.`
    : lift > 2 && peak > 2000
      ? `On ${F.knob(pos)}, the knob barely touches the sound, and the pickup's sparkle peak comes through at ${F.hz(peak)}.`
      : `On ${F.knob(pos)}, the treble starts falling at about ${F.hz(e.funcs.corner())}, and 5 kHz comes out ${F.db(g)}.`;
}
function draw() { drawCircuit(); drawCurve(); readout(); }

// ---------- sound ----------
function say(t) { $("msg").textContent = t; }
async function loadRiff() {
  const f = await fetch("audio/lead.wav");
  if (!f.ok) throw Error(f.status);
  const d = new DataView(await f.arrayBuffer()), x = new Float32Array((d.byteLength - 44) / 2);
  let top = 0;
  for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs((x[i] = d.getInt16(44 + i * 2, true) / 32768)));
  for (let i = 0; i < x.length; i++) x[i] *= 0.3 / top; // a typical single-coil pickup, at its loudest
  worker.postMessage({ riff: "lead", samples: x });
}
async function render() { // the riff through the circuit at the knob's current position
  if (busy) { again = true; return; }
  busy = true;
  try { await (loaded ??= loadRiff()); } catch {
    busy = false; loaded = null; stop();
    return say("The riff couldn't load. Check your connection, then press Play to try again.");
  }
  const want = pos, slow = setTimeout(() => say("Updating the sound…"), 400);
  worker.onmessage = ({ data }) => {
    clearTimeout(slow); say(""); busy = false; heard = data;
    if (on) swap();
    if (again || want !== pos) { again = false; render(); }
  };
  worker.postMessage({ demo: true, key: String(want), settings: { TONE: want }, riff: "lead" });
}
function swap() { // crossfade to the new render without losing our place in the riff
  const t = ctx.currentTime + 0.02, buf = ctx.createBuffer(1, heard.audio.length, S.RATE), src = ctx.createBufferSource(), env = ctx.createGain();
  buf.copyToChannel(heard.audio, 0);
  src.buffer = buf; src.loop = true; src.connect(env).connect(ctx.destination);
  env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(1, t + 0.03);
  src.start(t, (((t - startAt) % buf.duration) + buf.duration) % buf.duration);
  if (live) { live.env.gain.cancelScheduledValues(t); live.env.gain.setTargetAtTime(0, t, 0.01); live.src.stop(t + 0.08); }
  live = { src, env };
}
function stop() {
  on = false; $("play").textContent = "Play";
  if (live && ctx) { live.env.gain.setTargetAtTime(0, ctx.currentTime, 0.01); live.src.stop(ctx.currentTime + 0.08); }
  live = null;
}
function play() {
  if (on) return stop();
  on = true; $("play").textContent = "Stop";
  if (navigator.audioSession) navigator.audioSession.type = "playback"; // keep sound on when an iPhone is on silent
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume().catch(() => {});
  startAt = ctx.currentTime + 0.02;
  if (heard && +heard.key === pos) swap(); else { say("Loading the riff…"); render(); }
}

// ---------- events ----------
$("play").addEventListener("click", play);
$("tone").addEventListener("input", (e) => {
  pos = e.target.value / 1000;
  $("tone-out").textContent = F.knob(pos);
  e.target.setAttribute("aria-valuetext", F.knob(pos));
  draw();
  if (on) render();
});
worker.onerror = () => say("The sound engine couldn't start. Reload the page to try again.");
fetch("circuits/tone-knob.json").then((r) => { if (!r.ok) throw Error(r.status); return r.json(); }).then((d) => {
  doc = d; worker.postMessage({ doc }); draw();
}).catch(() => say("The circuit couldn't load. Reload the page to try again."));
}
