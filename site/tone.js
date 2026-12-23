/* Inside the tone knob. Everything here reads from circuits/ts-tone.json, built from circuit.yaml:
   the part names and explanations, the drawing's labels, the curve and the sound. */
{
const $ = (id) => document.getElementById(id), S = self.Sound, C = self.Circuit, Y = "var(--mine)", MARK = "var(--mark)", L = "var(--draw)", OLD = "var(--other)";
const RIFFS = { lead: "Lead riff", chords: "Chords" };
const FREQS = Array.from({ length: 90 }, (_, i) => 40 * Math.pow(300, i / 89)); // 40 Hz to 12 kHz
const TREBLE = 3000;

const ohms = (v) => (v >= 1e6 ? +(v / 1e6).toPrecision(3) + "M" : v >= 1e3 ? +(v / 1e3).toPrecision(3) + "k" : Math.round(v) + " ohms");
const farads = (v) => (v >= 1e-6 ? +(v * 1e6).toPrecision(2) + " µF" : v >= 1e-9 ? +(v * 1e9).toPrecision(2) + " nF" : +(v * 1e12).toPrecision(2) + " pF");
const hertz = (f) => Math.round(f / (f >= 1000 ? 100 : 10)) * (f >= 1000 ? 100 : 10) + " Hz";
const db = (x) => 20 * Math.log10(x);
const track0 = (v) => (v < 2 ? "0" : ohms(v)); // the model keeps an ohm of contact, which isn't worth showing
const knob = (v) => (v * 10).toFixed(1).replace(/\.0$/, "") + " / 10";
const amount = (d) => { const a = Math.abs(d); return a < 1 ? "barely changed" : `<b>${a.toFixed(1)} dB ${d > 0 ? "louder" : "quieter"}</b>`; };

let doc, stock, values;
const CONTROLS = {
  TONE: { min: 0, max: 1, low: "Dark", high: "Bright", show: knob },
  R7: { min: 220, max: 10e3, log: true, low: "More cut", high: "Less cut", show: ohms },
  C5: { min: 22e-9, max: 1e-6, log: true, low: "Brighter", high: "Darker", show: farads },
  R9: { min: 47, max: 4.7e3, log: true, low: "Stronger knob", high: "Gentler knob", show: ohms },
  C6: { min: 22e-9, max: 1e-6, log: true, low: "Only the very top", high: "Reaches lower", show: farads },
  R11: { min: 220, max: 10e3, log: true, low: "Less boost", high: "More boost", show: ohms },
  "TONE.track": { name: "Tone knob track", min: 1e3, max: 100e3, log: true, low: "Smaller", high: "Bigger", show: ohms },
};

// ---------- the lesson ----------
const STEPS = [
  {
    id: "knob", nav: "The knob", title: "What's inside a knob", parts: ["TONE"], controls: ["TONE"], compare: null,
    lead: "Take the knob off a pedal and undo the nut, and you find a <b>potentiometer</b>, or pot: a strip of resistive material (the <b>track</b>) and a metal contact (the <b>wiper</b>) that slides along it when you turn the shaft. It has three pins: one at each end of the track, and one on the wiper.",
    after: [
      ["Two resistors that share one total", "The wiper splits the track into two resistors. Turn it, and one gets shorter while the other gets longer. <b>They always add up to the whole track</b>, 20,000 ohms (20k) here."],
      ["So a knob isn't magic", "Every knob on a pedal is a resistor you can change while you play. What it <i>does</i> depends entirely on where its three pins connect. That's the rest of this lesson."],
    ],
    now: (r) => `First pin to wiper: <b>${ohms(r.halves[0])}</b>. Wiper to last pin: <b>${ohms(r.halves[1])}</b>. Together they always make <b>${ohms(r.track)}</b>.`,
    try: "Turn it and watch the two numbers above the track in the drawing.",
    deep: "Tracks are usually carbon or conductive plastic. A <b>linear</b> track (often marked B) changes evenly as you turn. An <b>audio</b> track (often marked A) changes slowly at first and quickly at the end, which suits volume knobs. Markings vary between makers, so the datasheet is the final word.",
  },
  {
    id: "cut", nav: "Treble cut", title: "A treble cut that never moves", parts: ["R7", "C5", "R8"], controls: [], compare: "bypass",
    labels: ["With the tone section", "Straight from the distortion"],
    lead: "Before the knob does anything, the signal meets a resistor and a capacitor. This pair turns the treble down by the same amount, wherever the knob is.",
    after: [
      ["How a resistor and a capacitor make a filter", "The capacitor connects the signal to ground. High notes get through a capacitor easily, so they <b>drain away to ground</b>. Low notes can't, so they carry on to the op amp. The resistor in front limits how fast the drain can pull, and together the two set where the cut begins."],
      ["Why it's here", "Distortion adds lots of high, buzzy harmonics. This cut tames them. Without it, the pedal sounds thin and fizzy. Use the Without button to hear that."],
    ],
    now: (r) => `The cut starts around <b>${hertz(r.corner)}</b>. By ${TREBLE.toLocaleString("en-US")} Hz, the sound is about <b>${Math.abs(r.at(TREBLE)).toFixed(0)} dB quieter</b> than it went in. The knob is in the middle for now, and you'll soon see why that matters so little.`,
    try: "Play the chords and switch between With and Without. Most of the difference is in the fizz.",
    deep: "The cut starts at 1 ÷ (2π × resistor × capacitor): 1 ÷ (2π × 1,000 × 0.00000022) ≈ 720 Hz. Well above that, the voltage halves every time the pitch doubles. The 10k resistor (R8) only holds the input at 4.5 V. It's too large to change the sound much.",
    set: { TONE: 0.5 },
  },
  {
    id: "drain", nav: "Two jobs", title: "One knob, two opposite jobs", parts: ["TONE", "R9", "C6", "U2", "R11"], controls: ["TONE"], compare: "middle",
    labels: ["Your setting", "Knob in the middle"],
    lead: "The wiper leads to a second drain: a 220-ohm resistor and a capacitor to ground. The two ends of the track go to the op amp's two inputs. <b>Which input the drain is closer to decides whether the knob cuts treble or boosts it.</b>",
    after: [
      ["Turned toward Dark", "The drain is close to the op amp's <b>+ input</b>, right where the treble-cut capacitor is. Two drains now pull treble away before the op amp copies the signal, so it gets darker."],
      ["Turned toward Bright", "The drain is close to the <b>− input</b>. That input watches the op amp's own output, through the 1k feedback resistor. Treble leaks out of that path, so the op amp sees too little treble coming back and <b>pushes harder at treble to make up for it</b>. That boost puts back what the fixed cut took away."],
      ["Same parts, opposite effect", "Nothing changed but where the drain connects. A part's job comes from where it sits in the circuit."],
    ],
    now: (r) => `Compared with the knob in the middle, ${TREBLE.toLocaleString("en-US")} Hz is ${amount(r.at(TREBLE) - r.middle(TREBLE))}.`,
    try: "Turn it all the way each way. Then try 3 and 7. Can you hear much difference between those two?",
    deep: "At the bright end, the op amp boosts by 1 + feedback resistor ÷ drain. For treble, the capacitor barely counts, so that's 1 + 1,000 ÷ 220 ≈ 5.5 times, about 15 dB. That's enough to cancel the fixed cut.",
  },
  {
    id: "end", nav: "The last tenth", title: "Why it all happens at the end", parts: ["TONE", "R9", "R7", "R11"], controls: ["TONE"], compare: "middle",
    labels: ["Your setting", "Knob in the middle"],
    lead: "If you turned the knob slowly, you probably noticed: from about 2 to 8, very little happens. Then the last bit of the turn changes everything. That isn't a fault in this page. It follows from the parts.",
    after: [
      ["Compare the resistances", "The drain resistor is only <b>220 ohms</b>. The resistors it competes with, the 1k treble-cut resistor and the 1k feedback resistor, are about 1,000. With the wiper in the middle there's <b>10,000 ohms</b> of track between the drain and either input, so it can hardly pull on them. It only takes over once the wiper is within about a thousand ohms of an end: the last twentieth of the track."],
      ["What designers can do about it", "Pot makers sell tracks that change unevenly as you turn (called <b>tapers</b>). A <b>smaller track</b> also helps: with a 2k track, the wiper is never far from either end, so the knob works across its whole turn. A bigger drain resistor doesn't help. It weakens the knob everywhere. You can try both in the next step."],
    ],
    now: (r) => `On this circuit, turning from 2 to 8 changes ${TREBLE.toLocaleString("en-US")} Hz by <b>${r.spread(0.2, 0.8).toFixed(1)} dB</b>. Turning from 9 to 10 changes it by <b>${r.spread(0.9, 1).toFixed(1)} dB</b>.`,
    try: "Set the knob to 9, then nudge it to 10.",
    deep: "This is why it pays to open the box. Numbers printed around a knob say nothing about where its effect is. The resistance values do.",
  },
  {
    id: "design", nav: "Design", title: "Now design your own", parts: [], controls: ["TONE", "TONE.track", "R7", "C5", "R9", "C6", "R11"], compare: "stock", free: true,
    labels: ["Your design", "Stock"],
    lead: "Every value here is a real part you could solder in. Change them, watch the curve, listen, and compare with stock.",
    now: (r) => `Compared with stock, ${TREBLE.toLocaleString("en-US")} Hz is ${amount(r.at(TREBLE) - r.stockAt(TREBLE))}. ` +
      (r.spread(0.2, 0.8) > 3 ? "The knob now does useful work through the middle of its turn." : "The knob still does most of its work at the ends."),
    try: "Set the track to about 2k and turn the knob slowly. Then put it back and try a bigger drain resistor instead.",
  },
];

// ---------- state ----------
let step = 0, riff = "lead", side = "with", real = false;
const current = () => STEPS[step];
function settingsFor(which) {
  const s = current();
  if (which === "with") return { ...values };
  if (s.compare === "middle") return { ...values, TONE: 0.5 };
  if (s.compare === "stock") return { ...stock };
  return null;
}
const bypass = (which) => which === "without" && current().compare === "bypass";
const hasOther = () => !!current().compare;

// ---------- numbers for the text ----------
function facts() {
  const at = (f, set = values) => db(C.response(doc, set, [f])[0]);
  const track = values["TONE.track"], pos = values.TONE;
  return {
    track, halves: [Math.max(track * pos, 1), Math.max(track * (1 - pos), 1)],
    corner: 1 / (2 * Math.PI * values.R7 * values.C5),
    at: (f) => at(f), middle: (f) => at(f, { ...values, TONE: 0.5 }), stockAt: (f) => at(f, stock),
    spread: (a, b) => Math.abs(at(TREBLE, { ...values, TONE: b }) - at(TREBLE, { ...values, TONE: a })),
  };
}

// ---------- sound ----------
let ctx, on = false, startAt = 0, live = {}, busy = false;
const loads = {}, result = {}, waiting = {};
const worker = new Worker("tone-worker.js");
worker.onerror = () => say("The sound engine couldn't start. Reload the page to try again.");
function say(t) { $("msg").textContent = t; }

async function loadClip(r) { // 48 kHz 16-bit mono from build.py, 16384 = 1 volt
  const f = await fetch(`audio/${r}_clip.wav`);
  if (!f.ok) throw Error(f.status);
  const d = new DataView(await f.arrayBuffer()), x = new Float32Array((d.byteLength - 44) / 2);
  for (let i = 0; i < x.length; i++) x[i] = d.getInt16(44 + i * 2, true) / 16384;
  worker.postMessage({ clip: x, riff: r });
}
function ask(which) {
  const p = settingsFor(which), by = bypass(which);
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
  try { await (loads[want] ??= loadClip(want)); } catch {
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
    result[which] = data;
    if (on) { swap(which); mix(); }
    say(which === "with" && !data.withinRails ? "The op amp is hitting its limit here, so this section is distorting too. You can hear it." : "");
    pump();
  };
  worker.postMessage({ key: job.key, settings: job.p, bypass: job.by, riff });
}
const level = (which) => (which === side || (!result.without && which === "with") ? (real && hasOther() ? result[which]?.real ?? 1 : 1) : 0);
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

// ---------- drawing ----------
const dash = (c) => (c === OLD ? ' stroke-dasharray="7 5"' : ""); // what you're comparing with is always dashed, so it never rests on color alone
const ln = (d, c = L, w = 2.5) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"${dash(c)}/>`;
const tx = (x, y, s, c = L, a = "middle", z = 16) => `<text x="${x}" y="${y}" fill="${c}" text-anchor="${a}" font-size="${z}">${s}</text>`;
const resH = (x, y, len, c) => ln(`M${x} ${y}l${len / 12} -10` + Array.from({ length: 5 }, (_, i) => ` l${len / 6} ${i % 2 ? -20 : 20}`).join("") + ` l${len / 12} -10`, c);
const resV = (x, y, len, c) => ln(`M${x} ${y}l-10 ${len / 12}` + Array.from({ length: 5 }, (_, i) => ` l${i % 2 ? -20 : 20} ${len / 6}`).join("") + ` l-10 ${len / 12}`, c);
const capV = (x, y, c) => ln(`M${x - 16} ${y}h32M${x - 16} ${y + 10}h32`, c, 3);
const capH = (x, y, c) => ln(`M${x} ${y - 16}v32M${x + 10} ${y - 16}v32`, c, 3);
const gnd = (x, y, c = L) => ln(`M${x - 14} ${y}h28M${x - 9} ${y + 6}h18M${x - 4} ${y + 12}h8`, c);
const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="4" fill="${L}"/>`;

function part(id, body) {
  const p = doc.parts[id];
  return `<g class="part" data-id="${id}" tabindex="0" role="button" aria-label="${p.name}">${body}</g>`;
}
function drawCircuit() {
  const hot = new Set(current().parts), k = (id) => (hot.has(id) ? MARK : L), v = values;
  const wx = 260 + 160 * v.TONE, halves = facts().halves;
  let s = "";
  // wires
  s += ln("M24 110H60M120 110H460M160 110V165M160 175V196M210 110V96M210 40V28M260 110V250M460 170H420V250M420 212H460M520 212H580V140M550 140H620M630 140H690M690 140H745M690 140V158M690 218V232M340 290V298M340 340V352M340 362V372");
  s += dot(160, 110) + dot(210, 110) + dot(260, 110) + dot(420, 212) + dot(580, 140) + dot(690, 140);
  s += `<circle cx="20" cy="110" r="5" fill="none" stroke="${L}" stroke-width="2.5"/>` + tx(16, 140, "From the distortion", L, "start", 14);
  s += ln("M735 132l10 8-10 8") + tx(752, 128, "To amp", L, "end", 14);
  s += tx(210, 22, "4.5 V", L, "middle", 14) + gnd(160, 196) + gnd(690, 232) + gnd(340, 372);
  // parts
  s += part("R7", resH(60, 110, 60, k("R7")) + tx(90, 88, `R7 ${ohms(v.R7)}`, k("R7"), "middle", 14));
  s += part("C5", capV(160, 165, k("C5")) + tx(182, 176, farads(v.C5), k("C5"), "start", 14));
  s += part("R8", resV(210, 40, 56, k("R8")) + tx(226, 72, ohms(doc.parts.R8.value), k("R8"), "start", 14));
  s += part("U2", ln("M460 84V196L550 140Z", k("U2")) + tx(472, 116, "+", k("U2"), "middle", 18) + tx(472, 176, "−", k("U2"), "middle", 18) + tx(500, 146, "op amp", k("U2"), "middle", 12));
  s += part("R11", resH(460, 212, 60, k("R11")) + tx(490, 236, `R11 ${ohms(v.R11)}`, k("R11"), "middle", 14));
  s += part("C7", capH(620, 140, L) + tx(625, 112, farads(doc.parts.C7.value), L, "middle", 14));
  s += part("RV", resV(690, 158, 60, L) + tx(706, 192, ohms(doc.parts.RV.value), L, "start", 14));
  // the track: a long zigzag from the first pin (x 260) to the last (x 420)
  const track = "M260 250l6.67 -10" + Array.from({ length: 11 }, (_, i) => ` l13.33 ${i % 2 ? -20 : 20}`).join("") + " l6.67 -10";
  s += part("TONE", ln(track, k("TONE")) + ln(`M${wx} 290V262`, k("TONE"), 3) + `<path d="M${wx - 7} 268L${wx} 256L${wx + 7} 268Z" fill="${k("TONE")}"/>` +
    ln(`M${wx} 290H340`) + tx(340, 212, `Tone knob, ${ohms(values["TONE.track"])} track`, k("TONE"), "middle", 13) +
    tx(Math.min((260 + wx) / 2, 372), 234, track0(halves[0]), k("TONE"), "middle", 13) + tx(Math.max((wx + 420) / 2, 308), 234, track0(halves[1]), k("TONE"), "middle", 13) +
    tx(250, 256, "Dark", k("TONE"), "end", 13) + tx(430, 270, "Bright", k("TONE"), "start", 13));
  s += part("R9", resV(340, 298, 42, k("R9")) + tx(356, 324, `R9 ${ohms(v.R9)}`, k("R9"), "start", 14));
  s += part("C6", capV(340, 352, k("C6")) + tx(362, 362, farads(v.C6), k("C6"), "start", 14));
  $("circuit").innerHTML = s;
}
function drawCurve() {
  const W = 600, H = 230, x0 = 44, x1 = W - 10, y0 = 12, y1 = H - 30, lo = -24, hi = 6;
  const X = (f) => x0 + (x1 - x0) * Math.log(f / FREQS[0]) / Math.log(FREQS[FREQS.length - 1] / FREQS[0]);
  const Yv = (d) => y0 + (y1 - y0) * (hi - Math.max(lo, Math.min(hi, d))) / (hi - lo);
  const path = (g) => "M" + FREQS.map((f, i) => `${X(f).toFixed(1)} ${Yv(db(g[i])).toFixed(1)}`).join("L");
  let s = "";
  for (const d of [0, -6, -12, -18, -24]) s += ln(`M${x0} ${Yv(d)}H${x1}`, "var(--grid)", 1) + tx(x0 - 6, Yv(d) + 5, d ? d : "0 dB", "var(--soft)", "end", 12);
  for (const f of [100, 1000, 10000]) s += ln(`M${X(f)} ${y0}V${y1}`, "var(--grid)", 1) + tx(X(f), y1 + 18, f >= 1000 ? f / 1000 + " kHz" : f + " Hz", "var(--soft)", "middle", 12);
  s += ln(`M${X(TREBLE)} ${y0}V${y1}`, "var(--outline)", 1) + tx(X(TREBLE) + 4, y0 + 12, "3 kHz", "var(--soft)", "start", 11);
  const other = settingsFor("without");
  if (current().compare === "bypass") s += ln(`M${x0} ${Yv(0)}H${x1}`, OLD, 2.5);
  else if (other) s += ln(path(C.response(doc, other, FREQS)), OLD, 2.5);
  s += ln(path(C.response(doc, values, FREQS)), Y, 3.5);
  $("curve").innerHTML = s;
  const [a, b] = current().labels || ["", ""];
  $("curvecap").innerHTML = `How loud each pitch comes out, low notes on the left, high on the right. <span style="color:${Y}">■</span> ${a || "This setting"}` + (hasOther() ? ` &nbsp;<span style="color:${OLD}">┅</span> ${b}` : "");
}

// ---------- panel ----------
function control(id) {
  const c = CONTROLS[id], v = values[id], name = c.name || (id === "TONE" ? "Tone knob" : doc.parts[id].name);
  const pos = c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min);
  return `<div class="ctl"><label class="top" for="c-${id.replace(".", "-")}"><span>${name}</span><output id="o-${id.replace(".", "-")}">${c.show(v)}</output></label>
    <input type="range" id="c-${id.replace(".", "-")}" data-id="${id}" min="0" max="1000" value="${Math.round(pos * 1000)}" aria-valuetext="${c.show(v)}">
    <div class="ends"><span>${c.low}</span><span>${c.high}</span></div></div>`;
}
function readout() { const n = current().now; const el = $("now"); if (el && n) el.innerHTML = n(facts()); }
function drawPanel() {
  const s = current();
  let h = `<h1>${s.title}</h1><p class="lead">${s.lead}</p>`;
  if (s.controls.length) h += `<div class="box${s.free ? " free" : ""}">${s.controls.map(control).join("")}<p class="now" id="now"></p></div>`;
  else h += `<div class="box"><p id="now"></p></div>`;
  if (s.try) h += `<p><span class="tag">Try this:</span> ${s.try}</p>`;
  for (const [t, p] of s.after || []) h += `<h2>${t}</h2><p>${p}</p>`;
  if (s.free) h += `<p><button id="reset">Back to stock</button></p>`;
  if (s.deep) h += `<details><summary>The numbers</summary><p>${s.deep}</p></details>`;
  h += `<div id="about"></div><div class="next">` + (step ? `<button id="back">Back</button>` : "") +
       (step < STEPS.length - 1 ? `<button id="next" class="go">Next: ${STEPS[step + 1].nav}</button>` : `<a class="go" href="overdrive.html" style="padding:9px 14px;border-radius:6px;text-decoration:none">Back to the overdrive lesson</a>`) + `</div>`;
  $("panel").innerHTML = h;
  readout();
}
function drawSteps() {
  $("steps").innerHTML = STEPS.map((s, i) => `<button id="s-${s.id}" data-step="${i}"${i === step ? ' aria-current="step"' : ""}>${i + 1}. ${s.nav}</button>`).join("");
}
function drawPlayer() {
  $("play").textContent = on ? "Stop" : "Play";
  $("riffs").innerHTML = Object.entries(RIFFS).map(([k, n]) => `<button id="riff-${k}" data-riff="${k}" aria-pressed="${k === riff}">${n}</button>`).join("");
  const labels = current().labels;
  $("ab").hidden = $("realwrap").hidden = !hasOther();
  if (labels) $("ab").innerHTML = ["with", "without"].map((k, i) => `<button id="ab-${k}" data-side="${k}" aria-pressed="${side === k}">${labels[i]}</button>`).join("");
}
function about(id) {
  const p = doc.parts[id];
  $("tip").innerHTML = `<b>${p.name}.</b> ${p.why}`;
}
function go(i) {
  step = Math.max(0, Math.min(STEPS.length - 1, i));
  Object.assign(values, current().set || {});
  if (!hasOther()) side = "with";
  drawSteps(); drawPanel(); update();
  $("tip").textContent = "Every part here is real. Tap one to read what it does.";
}

// ---------- events ----------
document.addEventListener("click", (e) => {
  const t = e.target.closest("button,[data-id].part");
  if (!t) return;
  if (t.id === "play") play();
  else if (t.dataset.step) go(+t.dataset.step);
  else if (t.dataset.riff) { riff = t.dataset.riff; for (const k in live) fade(live[k], ctx.currentTime); live = {}; delete result.with; delete result.without; if (on) say("Loading the riff…"); update(); }
  else if (t.dataset.side) { side = t.dataset.side; mix(); drawPlayer(); }
  else if (t.id === "next") { go(step + 1); scrollTo({ top: 0, behavior: "smooth" }); }
  else if (t.id === "back") go(step - 1);
  else if (t.id === "reset") { Object.assign(values, stock); drawPanel(); update(); }
  else if (t.classList.contains("part")) about(t.dataset.id);
});
document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.classList?.contains("part")) { e.preventDefault(); about(e.target.dataset.id); } });
document.addEventListener("input", (e) => {
  if (e.target.id === "real") { real = e.target.checked; return mix(); }
  const id = e.target.dataset.id;
  if (!id) return;
  const c = CONTROLS[id], u = e.target.value / 1000;
  values[id] = c.log ? c.min * Math.pow(c.max / c.min, u) : c.min + (c.max - c.min) * u;
  $(`o-${id.replace(".", "-")}`).textContent = c.show(values[id]);
  e.target.setAttribute("aria-valuetext", c.show(values[id]));
  update();
});

// ---------- start ----------
fetch("circuits/ts-tone.json").then((r) => { if (!r.ok) throw Error(r.status); return r.json(); }).then((d) => {
  doc = d;
  stock = Object.fromEntries(Object.entries(doc.parts).filter(([, p]) => p.kind !== "opamp" && p.kind !== "input")
    .map(([id, p]) => [id, p.kind === "pot" ? p.position : p.value]));
  stock["TONE.track"] = doc.parts.TONE.value;
  values = { ...stock };
  worker.postMessage({ doc });
  go(0);
}).catch(() => say("The circuit couldn't load. Reload the page to try again."));
}
