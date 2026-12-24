/* The circuit editor. You draw a schematic from catalog parts; the drawing is the circuit
   (schematic.js works out what connects to what), the same solver as the lessons plays it, and
   the parts list comes from the catalog (parts.js).

   A design is plain JSON, saved to your account, to a file, or as a draft in this browser:
     { version: 1, name, input_volts, parts: { R1: { kind, value, part, taper, position, ... } },
       drawing: { size, wires, grounds, labels, dots, text, boxes, parts: { R1: { from, to } } } }
   The drawing is the same format the lessons use, so any course circuit opens here unchanged. */
{
const $ = (id) => document.getElementById(id), F = self.Faults, M = self.Meter, C = self.Circuit, S = self.Sound, D = self.Draw, P = self.Parts, K = self.LessonKit, X = self.Schematic, A = self.Account;
const GRID = 10, DRAFT = "brainongain.editor", Y = "var(--mark)", RED = "var(--red)", L = "var(--draw)", SOFT = "var(--soft)";
const FREQS = Array.from({ length: 120 }, (_, i) => 30 * Math.pow(16000 / 30, i / 119));
const esc = D.esc;
const SEMIS = P.SEMICONDUCTORS;
const KINDS = { // what each toolbar part places
  resistor: { prefix: "R", name: "Resistor", make: () => ({ kind: "resistor", value: 10e3 }) },
  capacitor: { prefix: "C", name: "Capacitor", make: () => ({ kind: "capacitor", value: 100e-9, type: "film" }) },
  pot: { prefix: "RV", name: "Knob (potentiometer)", make: () => ({ kind: "pot", value: 100e3, taper: "linear", position: 0.5 }) },
  diode: { prefix: "D", name: "Diode", make: () => ({ kind: "diode", part: "1N914" }) },
  transistor: { prefix: "Q", name: "Transistor", make: () => ({ kind: "transistor", part: "2N5088" }) },
  opamp: { prefix: "U", name: "Op amp", make: () => ({ kind: "opamp", part: "JRC4558D" }) },
  triode: { prefix: "V", name: "Tube (triode)", make: () => ({ kind: "triode", part: "12AX7" }) },
  pentode: { prefix: "V", name: "Tube (pentode)", make: () => ({ kind: "pentode", part: "EL34" }) },
  battery: { prefix: "BAT", name: "Battery", make: () => ({ kind: "battery", value: 9 }) },
  input: { prefix: "IN", name: "Guitar input", make: () => ({ kind: "input", name: "Guitar" }) },
  source: { prefix: "HT", name: "High-voltage supply", make: () => ({ kind: "source", value: 250, name: "High-voltage supply" }) },
  mains: { prefix: "WALL", name: "Wall socket", make: () => ({ kind: "mains", value: 120, freq: 60, name: "Wall socket" }) },
  powertx: { prefix: "PT", name: "Power transformer", make: () => transformer("290BX") },
  rectifier: { prefix: "V", name: "Rectifier tube", make: () => ({ kind: "rectifier", part: "5AR4" }) },
  choke: { prefix: "CH", name: "Choke", make: () => transformer("194A") },
  outputtx: { prefix: "OT", name: "Output transformer", make: () => transformer("1750H") },
};
/* What a transformer in the catalog is for, by the windings a drawing shows: the ones on the left of its core, then the rest.
   Heater windings aren't drawn (tubes here are always warm), and nor is a tap for the bias. */
const TRANSFORMERS = [
  { name: "Power transformer", left: 1, windings: ["primary", "high1", "high2"] },
  { name: "Output transformer, for a pair of tubes", left: 2, windings: ["plate1", "plate2", "speaker"] },
  { name: "Output transformer, for one tube", left: 1, windings: ["primary", "speaker"] },
  { name: "Choke", left: 1, windings: ["choke"] },
];
const familyOf = (part) => { const have = cat.transformer[part]?.simulation.windings ?? {}; return TRANSFORMERS.find((f) => f.windings.every((w) => w in have)); };
const transformer = (part) => { const f = familyOf(part); return { kind: "transformer", part, windings: [...f.windings], name: f.name }; };
const PLACED_AS = { powertx: "transformer", choke: "transformer", outputtx: "transformer" }; // tools that place the same kind of part
const MAINS_VALUES = [100, 110, 115, 120, 125, 220, 230, 240]; // volts RMS, around the world
// What each kind is called. The toolbar doesn't place coils: a lesson's opens, shows and simulates, but isn't offered.
const KIND_NAMES = { ...Object.fromEntries(Object.entries(KINDS).filter(([k]) => !PLACED_AS[k]).map(([k, v]) => [k, v.name])), inductor: "Coil", transformer: "Transformer" };
const kindName = (p) => (p.kind === "transformer" ? familyOf(p.part)?.name ?? "Transformer" : p.kind === "source" && p.value < 0 ? "Bias supply" : p.kind === "source" && p.value <= 9 ? "Reference voltage" : KIND_NAMES[p.kind]);
const CENTRED = ["transistor", "opamp", "triode", "pentode", "rectifier", ...Object.keys(PLACED_AS)]; // placed by their middle (`at`), and can't be turned
const HT_VALUES = [100, 150, 200, 250, 300, 350, 400, 450]; // the editor's high-voltage supply, in volts
// Where a part's pins are on the real thing, from the catalog (see site/pins.js).
function pinoutOf(p) {
  const e = p.kind === "pot" ? cat.pot : SEMIS.includes(p.kind) && p.part ? cat[p.kind][p.part] : null;
  if (!e) return null;
  if (!e.package) return e.pin_note ? { note: e.pin_note.trim() } : null;
  return { package: { id: e.package, ...cat.packages[e.package] }, pins: e.pins, channels: e.channels || 1, other: e.other, note: e.pin_note?.trim() };
}

let cat, course = [];
let design, savedId = null, dirty = false;
let model = { parts: {}, doc: null, problems: [], marks: [], readings: [] }; // what the drawing works out to (see analyse)
let tool = "select", turns = 0, selected = null, ghost = null, wiring = null, drag = null, pointer = null, labelText = "+9 V";
let undos = [], redos = [];
let bench = null, hearGood = false; // repair mode: { data, index, tries, fixed, hint }, and whether we're hearing a working one
let probes = [], listenAt = null;
let meterMode = "volts", leads = []; // the meter's setting, and where its two leads are (red first) for the power-off settings // where the probe has touched (drawing points), and which reading we're listening at

// ---------- designs ----------
function blank() {
  return {
    version: 1, name: "My pedal", input_volts: 0.3,
    parts: { IN: KINDS.input.make() },
    drawing: { size: [1000, 560], wires: [], grounds: [[60, 360]], labels: [[900, 270, "Out"]], dots: [], parts: { IN: { from: [60, 300], to: [60, 360], short: "Guitar", label: [24, 0, "start"] } } },
  };
}
// Make sure something loaded from a file or the API is a design, and fill in what's optional.
function clean(d) {
  const bad = (why) => { throw Error(`That isn't a design this editor can open: ${why}.`); };
  if (!d || typeof d !== "object" || typeof d.parts !== "object" || typeof d.drawing !== "object") bad("it has no parts or drawing");
  const out = { version: 1, name: String(d.name || "My pedal").slice(0, 100), input_volts: [0.15, 0.3, 1].includes(d.input_volts) ? d.input_volts : 0.3, parts: {}, drawing: {} };
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const point = (p) => Array.isArray(p) && p.length === 2 && p.every(num);
  for (const [pid, p] of Object.entries(d.parts)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(pid)) bad(`the part name ${pid} isn't allowed`);
    if (!KIND_NAMES[p?.kind]) bad(`${pid} is a kind of part it doesn't know`);
    const q = { kind: p.kind };
    for (const k of ["value", "position", "freq"]) if (k in p) { if (!num(p[k])) bad(`${pid} has a ${k} that isn't a number`); q[k] = p[k]; }
    for (const k of ["taper", "type", "stand_in", "name", "why", "part"]) if (typeof p[k] === "string") q[k] = p[k].slice(0, 400);
    if (p.kind === "transformer" && p.windings !== undefined) {
      const have = Object.keys(cat.transformer[q.part]?.simulation.windings || {});
      if (!Array.isArray(p.windings) || !p.windings.length || !p.windings.every((w) => have.includes(w))) bad(`${pid} has windings its transformer doesn't`);
      q.windings = [...p.windings];
    }
    if (SEMIS.includes(p.kind)) {
      if (q.part && !cat[p.kind][q.part]) bad(`there's no ${p.kind} ${q.part} in the catalog`);
      if (!q.part) { if (p.model && typeof p.model === "object") q.model = p.model; else bad(`${pid} has no part number`); }
    } else if (!["input"].includes(p.kind) && !num(q.value)) bad(`${pid} has no value`);
    if (p.kind === "mains" && ![50, 60].includes(q.freq ??= 60)) bad(`${pid} isn't 50 or 60 Hz`); // the solver steps in whole cycles of the wall
    out.parts[pid] = q;
  }
  if ([2, 3].includes(d.tuned?.oversample)) out.tuned = { oversample: d.tuned.oversample, shape: num(d.tuned.shape) ? d.tuned.shape : null };
  const g = d.drawing;
  out.drawing.size = point(g.size) ? g.size : [1000, 560];
  out.drawing.wires = (g.wires || []).filter((w) => Array.isArray(w) && w.length >= 4 && w.length % 2 === 0 && w.every(num));
  out.drawing.grounds = (g.grounds || []).filter(point);
  out.drawing.labels = (g.labels || []).filter((l) => Array.isArray(l) && num(l[0]) && num(l[1]) && typeof l[2] === "string").map(([x, y, t, a]) => [x, y, t.slice(0, 40), ["start", "end", "above", "below"].includes(a) ? a : "start"]);
  out.drawing.text = (g.text || []).filter((t) => Array.isArray(t) && num(t[0]) && num(t[1]) && typeof t[2] === "string");
  out.drawing.boxes = (g.boxes || []).filter((b) => Array.isArray(b) && b.slice(0, 4).every(num));
  out.drawing.dots = [];
  out.drawing.parts = {};
  for (const pid of Object.keys(out.parts)) {
    const q = g.parts?.[pid];
    if (!q || !(q.at ? point(q.at) : point(q.from) && point(q.to))) bad(`${pid} isn't placed in the drawing`);
    out.drawing.parts[pid] = JSON.parse(JSON.stringify(q));
  }
  return out;
}
const fromLesson = (l) => { // a course circuit, as a design
  const parts = {};
  for (const [pid, p] of Object.entries(l.circuit.parts)) {
    const q = { kind: p.kind };
    for (const k of ["value", "taper", "position", "stand_in", "type", "name", "why", "windings", "freq"]) if (k in p) q[k] = p[k];
    if (SEMIS.includes(p.kind)) { q.part = P.partNumber(cat, p); if (!q.part) q.model = p.model; }
    parts[pid] = q;
  }
  const drawing = { ...l.drawing, labels: [...(l.drawing.labels || [])] };
  if (!drawing.labels.some((x) => x[2] === "Out")) { // the lesson names its output in the circuit file: label it, at the rightmost pin there
    const outs = [];
    for (const [pid, p] of Object.entries(l.circuit.parts)) {
      const g = l.drawing.parts[pid], pts = g ? X.pinPoints(p, g) : {};
      for (const [pin, net] of Object.entries(p.pins)) if (net === l.circuit.output && pts[pin]) outs.push(pts[pin]);
    }
    const at = outs.sort((a, b) => b[0] - a[0] || a[1] - b[1])[0];
    if (at) drawing.labels.push([at[0], at[1], "Out", "start"]);
  }
  return clean({ name: l.title, input_volts: l.input_volts, parts, drawing, tuned: { oversample: l.circuit.oversample } });
};

// What the solver and the drawing code need for one part.
function simPart(pid, p) {
  const q = { kind: p.kind, name: p.name || KIND_NAMES[p.kind] || pid,
    pins: p.kind === "pot" ? [0, 0, 0] : p.kind === "transistor" ? { collector: 0, base: 0, emitter: 0 } : p.kind === "opamp" ? { plus: 0, minus: 0, out: 0, power: 0 }
      : p.kind === "triode" ? { plate: 0, grid: 0, cathode: 0 } : p.kind === "pentode" ? { plate: 0, screen: 0, grid: 0, cathode: 0 }
      : p.kind === "rectifier" ? { plate1: 0, plate2: 0, cathode: 0 } : [0, 0] };
  for (const k of ["value", "taper", "position", "stand_in", "type", "part", "freq"]) if (k in p) q[k] = p[k];
  if (SEMIS.includes(p.kind)) q.model = (p.part && cat[p.kind][p.part]?.simulation) || p.model;
  if (p.kind === "transformer") { // two pins per winding it uses: each one's start, then its end
    q.windings = p.windings || Object.keys(q.model.windings);
    q.pins = q.windings.flatMap(() => [0, 0]);
  }
  if (p.kind === "input") q.value = 1;
  const where = pinoutOf(p);
  if (where) q.pinout = where;
  return q;
}
function valueText(pid) { // printed under the part's name, unless the name already says it
  const v = valueOf(pid);
  return v === design.drawing.parts[pid]?.short ? "" : v;
}
function valueOf(pid) {
  const p = design.parts[pid];
  if (!p) return "";
  if (["resistor", "capacitor", "battery"].includes(p.kind)) return P.show(p.kind, p.value);
  if (p.kind === "pot") return (cat.pot.tapers[p.taper || "linear"] || "") + P.show("pot", p.value);
  if (SEMIS.includes(p.kind)) return p.part || p.model?.name || "";
  if (p.kind === "source") return `${+p.value.toPrecision(3)} V`;
  if (p.kind === "mains") return `${+p.value.toPrecision(3)} V, ${p.freq} Hz`;
  if (p.kind === "inductor") return `${+p.value.toPrecision(3)} H`;
  return "";
}

// ---------- what the drawing works out to ----------
const key = X.key, same = (a, b) => a[0] === b[0] && a[1] === b[1];
function pinList() { // every pin: { pid, pin, p }
  const out = [];
  for (const [pid, g] of Object.entries(design.drawing.parts)) {
    const part = model.parts[pid] || simPart(pid, design.parts[pid]);
    for (const [pin, p] of Object.entries(X.pinPoints(part, g))) if (p) out.push({ pid, pin, p });
  }
  return out;
}
function analyse() {
  const parts = {}, last = model;
  for (const [pid, p] of Object.entries(design.parts)) parts[pid] = simPart(pid, p);
  model = { parts, doc: null, problems: [], marks: [], bom: [], readings: [] };
  const d = { ...design.drawing, dots: [] };
  const r = X.circuitFrom(d, parts, "Out");
  model.net = r.net; model.netAt = r.netAt; model.nodeAt = r.nodeAt;
  design.drawing.dots = r.junctions;
  const problems = model.problems, pins = pinList();
  const say = (text, at = null) => { problems.push({ text, at }); if (at) model.marks.push(at); };
  for (const m of r.problems) {
    const where = /^at (-?[\d.]+),(-?[\d.]+): (.*)$/.exec(m);
    if (!where) { say(m); continue; }
    const at = [+where[1], +where[2]];
    if (/dot/.test(where[3])) continue; // the editor places the dots itself
    const pin = pins.find((q) => key(q.p) === key(at));
    say(pin ? `${pin.pid} has a leg that isn't connected to anything.` : "A wire ends without connecting to anything.", at);
  }
  const kinds = Object.values(design.parts).map((p) => p.kind), count = (k) => kinds.filter((x) => x === k).length;
  if (!count("input")) say("Add the guitar input (Guitar in), so there's something to play through the circuit.");
  if (count("input") > 1) say("There can only be one guitar input.");
  const groups = {};
  for (const [ref, net] of Object.entries(r.net)) (groups[net] ??= []).push(ref);
  if (!groups.Out) say("Put an Out label where the signal leaves the pedal.");
  if (!groups.gnd) say("Nothing is connected to ground yet. Add a ground symbol.");
  if ((count("opamp") || count("transistor")) && !count("battery") && !count("source") && !count("mains")) say("Op amps and transistors need power. Add a battery.");
  if ((count("triode") || count("pentode")) && !count("mains") && !Object.values(design.parts).some((p) => p.kind === "source" && p.value > 9)) say("Tubes need a high-voltage supply. Add one, or a wall socket with a power transformer and a rectifier, and feed each plate from it.");
  if (count("mains") > 1) say("There can only be one wall socket.");
  for (const [net, refs] of Object.entries(groups)) {
    if (refs.length !== 1 || net.startsWith("net@") || net === "gnd" || net === "Out") continue;
    const [pid, pin] = refs[0].split(".");
    if (pin === "power") say(`${pid} takes its power from “${net}”, but nothing else is labelled ${net}. Put a ${net} label on the battery's + end, or change the op amp's power label.`);
    else say(`Only ${pid} connects to the label “${net}”. Labels join everything else with the same text.`);
  }
  for (const [pid, p] of Object.entries(parts)) { const why = P.problem(cat, pid, p); if (why) say(why); }
  if (r.output && !problems.length) {
    const good = { parts: r.parts, output: r.output, diodes: {}, transistors: {} }, fault = bench?.kind === "repair" && !bench.fixed ? bench.data.faults[bench.index] : null;
    const doc = fault ? { ...good, parts: F.apply(good.parts, fault) } : good; // on the repair bench, one part is secretly broken
    const now = settle(doc);
    try {
      if (bench) { model.good = good; model.goodOp = C.operating(good, {}); }
      if (solved?.key === now.key) took(solved);
      else if (count("mains")) { // switching an amp on takes a while: the last answer stays up meanwhile, if it's the same amp
        model.pending = now.key;
        if (last.doc === now.doc) { took(last); model.turned = now; } // only a knob or a value: it can be played already
        solveSoon(now);
      } else took(solved = { ...now, ...self.solveCircuit(now.doc, now.settings, FREQS) });
    } catch { say(UNSOLVED); }
  }
  if (!model.pending) wantSolved = null; // whatever the worker is still on, nobody's waiting for it
  model.bom = P.bom(cat, parts);
  measure();
  if (bench?.kind === "practice" && !bench.done && taskMet(bench.data.tasks[bench.index])) { // the leads are where the task asked
    const t = bench.data.tasks[bench.index], id = "practice:" + bench.name;
    bench.done = true;
    bench.reading = t.mode === "volts" ? volts(model.readings.find((r) => r.node === pinNode(t.at)).volts) : M.show(t.mode, model.lead);
    self.Progress.answered(id, String(bench.index));
    if (doneBefore(id).size === bench.data.tasks.length) self.Progress.finished(id, "done");
  }
}

const UNSOLVED = "The solver can't work this circuit out. Usually a point is only connected through capacitors, or a part is shorted out. Check the wiring.";
/* What's been solved goes into the model as one set: the circuit, its settings, and the voltages and curve they give. So
   while an amp's new answer is on its way, everything on the page still describes the last one. */
function took({ doc, settings, key, op, gain, idle }) { Object.assign(model, { doc, settings, key, op, gain, idle }); }
function measure() { // what the meter reads now
  model.readings = probes.map(read);
  model.lead = null;
  if (meterMode !== "volts" && leads.length === 2 && model.doc) {
    const [red, black] = leads.map((p) => model.nodeAt(p));
    model.lead = red && black ? M[meterMode](model.doc, model.settings, red, black) : null;
  }
}

/* A circuit as the solver gets it: `doc`, and `settings` for what a hand on the bench would change, its knobs and the values
   of its resistors and capacitors. Only new wiring or new parts make a new doc. The solver keeps an amp's idle state with
   its doc, and most knobs don't move it (restingKey in circuit.js), so turning one needn't switch the amp on again. */
let base = null, solved = null; // the doc in use, as { text, doc }, and the last thing solved
const VALUED = ["resistor", "capacitor", "pot"];
function settle(doc) {
  const settings = {}, bare = {};
  for (const [pid, p] of Object.entries(doc.parts)) {
    const { pinout, why, model: m, ...q } = p;
    if (p.kind === "pot") { settings[pid] = p.position; settings[pid + ".track"] = p.value; }
    else if (VALUED.includes(p.kind)) settings[pid] = p.value;
    if (VALUED.includes(p.kind)) { delete q.value; delete q.position; }
    bare[pid] = { ...q, model: m && m === cat[p.kind]?.[p.part]?.simulation ? undefined : m }; // (a worn tube on the repair bench isn't the catalog's)
  }
  // A course amp says how finely it needs stepping, checked at every setting its lesson uses. That holds while it's wired
  // the same way; anything else is stepped the usual four times a sample.
  const tuned = design.tuned, shape = tuned && hash(JSON.stringify(Object.entries(bare).map(([pid, p]) => [pid, p.kind, p.pins, p.windings])));
  if (tuned) tuned.shape ??= shape;
  const oversample = tuned && tuned.shape === shape ? tuned.oversample : undefined, text = JSON.stringify([bare, doc.output, oversample]);
  if (base?.text !== text) base = { text, doc: { ...doc, oversample } };
  return { doc: base.doc, settings, key: hash(text) + JSON.stringify(settings) };
}
const hash = (text) => { let h = 5381; for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) | 0; return h; };

// An amp run from the wall is solved in a worker, one at a time. Only the newest waits its turn, and an answer the drawing
// has moved on from is dropped.
const solver = new Worker("editor-worker.js"), asked = new Map();
let solverDoc = null, solving = false, wantSolved = null, asks = 0;
solver.onmessage = ({ data }) => { asked.get(data.id)?.(data); asked.delete(data.id); };
solver.onerror = () => say("The circuit solver couldn't start. Reload the page to try again.");
function askSolver(doc, m) {
  return new Promise((resolve) => { asked.set(++asks, resolve); solver.postMessage({ ...m, id: asks, doc: doc === solverDoc ? undefined : doc }); solverDoc = doc; });
}
async function solveSoon(now) {
  wantSolved = now;
  if (solving) return;
  solving = true;
  while (wantSolved) {
    const job = wantSolved, got = await askSolver(job.doc, { settings: job.settings, freqs: FREQS });
    if (wantSolved !== job && wantSolved?.key !== job.key) continue; // changed since: this answer is stale
    wantSolved = null;
    if (model.pending !== job.key) continue;
    model.pending = null;
    if (got.failed) { model.doc = null; model.problems.push({ text: UNSOLVED, at: null }); }
    else {
      if (got.idle) C.useIdle(job.doc, got.idle); // so probing it here is quick
      took(solved = { ...job, ...got });
    }
    measure(); draw(); readout(); problems(); curve(); sound(); drawPlayer();
  }
  solving = false;
}

// ---------- meter practice: each task is one measurement, done when the leads are in place ----------
function pinNode(ref) { // "Q1.base" -> the circuit's point there
  const [pid, pin] = ref.split("."), pins = model.good?.parts[pid]?.pins;
  return pins ? (Array.isArray(pins) ? pins[+pin] : pins[pin]) : null;
}
function taskMet(t) {
  if (!model.doc) return false;
  if (t.mode === "volts") return meterMode === "volts" && model.readings.some((r) => r.node === pinNode(t.at));
  if (meterMode !== t.mode || leads.length !== 2) return false;
  const [a, b] = leads.map((p) => model.nodeAt(p)), [x, y] = t.across.map(pinNode);
  return (a === x && b === y) || (t.mode !== "diode" && a === y && b === x); // the diode test cares which way round
}
// "Dig deeper" (deeper.js), once a task is done or a fault fixed: never before, since a section can name the fault.
const deepOnes = () => (bench?.done || bench?.fixed ? (bench.data.tasks || bench.data.faults)[bench.index].deeper || [] : []);
function deepFill() { // its formulas read the course's own copy of the circuit, with the knobs where they are now
  const knobs = {};
  for (const [pid, p] of Object.entries(design.parts)) if (p.kind === "pot") knobs[pid] = p.position;
  const e = K.bench(bench.circuit, knobs, bench.data.faults?.[bench.index]);
  return (text) => { try { return K.fill(text, e); } catch { return text; } };
}
const deeper = () => (deepOnes().length ? self.Deeper.html(deepOnes(), bench.data.sources, bench.index, deepFill()) : "");
const doneBefore = (id) => new Set(Object.keys(self.Progress.read().lessons[id]?.answered || {}));
function practicePanel(el) {
  const d = bench.data, t = d.tasks[bench.index], n = d.tasks.length, did = doneBefore("practice:" + bench.name).size;
  let h = `<h2>${esc(d.title)} <span class="kind">Task ${bench.index + 1} of ${n}${did ? ` · ${did} done` : ""}</span></h2>`;
  if (bench.index === 0 && !bench.done) h += `<p>${esc(d.intro)}</p>`;
  h += `<p class="ticket">${esc(t.ask)}</p>`;
  if (bench.done) {
    h += `<div class="verdict good" role="status"><p><b>✓ You read ${esc(bench.reading)}.</b></p><p>${esc(t.explain)}</p></div>` + deeper();
    h += bench.index + 1 < n ? `<p><button class="go" data-nexttask="1">Next measurement</button></p>`
      : `<p><b>All ${n} measured.</b> That's every setting on the meter, and when to use each. Next, put it to work: <a href="editor.html?repair=${encodeURIComponent(bench.name)}">fix a broken one</a>, or go <a href="course.html">back to the course map</a>.</p>`;
  } else h += `<p class="small">Setting: <b>${MODES[t.mode].name}</b>${MODES[t.mode].on ? ", power on" : ", power off"}.</p>`;
  el.innerHTML = h;
}

// ---------- the probe: a multimeter with its black lead on ground ----------
const LETTERS = "ABCDEF";
const PIN_WORDS = { collector: "collector", base: "base", emitter: "emitter", plus: "+ input", minus: "− input", out: "output", power: "power", plate: "plate", plate1: "plate", plate2: "plate", grid: "grid", cathode: "cathode", screen: "screen grid" };
function read(at, i) {
  const net = model.netAt(at), node = model.nodeAt(at), r = { letter: LETTERS[i], at, node, touching: touching(net) };
  if (model.doc && node) {
    r.volts = node === "gnd" ? 0 : model.op[node];
    r.gain = node === "gnd" ? 0 : C.response(model.doc, model.settings, [1000], node)[0];
  }
  return r;
}
function touching(net) { // what's on the point the probe touches, as a tech would say it: "Q1 collector, RC"
  if (net === null) return "Nothing: the probe isn't on a wire, pin or label.";
  const words = [];
  for (const [ref, n] of Object.entries(model.net)) {
    if (n !== net) continue;
    const [pid, pin] = ref.split("."), kind = design.parts[pid]?.kind;
    const w = PIN_WORDS[pin] ? `${pid} ${PIN_WORDS[pin]}` : kind === "pot" ? `${pid} ${["end", "wiper", "end"][+pin]}` : kind === "battery" ? `${pid} ${pin === "0" ? "+" : "−"}` : kind === "input" && pin === "0" ? "the guitar" : pid;
    if (!words.includes(w)) words.push(w);
  }
  const label = net === "gnd" ? "Ground" : net.startsWith("net@") ? null : `“${net}”`;
  return [label, ...words].filter(Boolean).join(", ") || "A wire that doesn't reach any part";
}
const volts = (v) => M.show("volts", v);
const MODES = { // the meter's settings: what each shows, and whether the power is on
  volts: { name: "DC volts", on: true },
  ohms: { name: "Resistance", on: false },
  continuity: { name: "Continuity", on: false },
  diode: { name: "Diode", on: false },
};
const times = (g) => (g < 0.005 ? "none" : `×${g >= 10 ? Math.round(g) : g.toPrecision(2)}`);
function probeClick(raw) {
  if (meterMode !== "volts") { // two leads: red, then black, then start again
    const p = snapWire(raw);
    if (!connects(p)) { status("Put the lead on a wire, a pin or a label."); return; }
    leads = leads.length === 2 ? [p] : [...leads, p];
    status(leads.length === 1 ? "Red lead placed. Now the black lead." : "");
    return refresh();
  }
  const p = snapWire(raw), i = probes.findIndex((q) => same(q, p));
  if (i >= 0) { probes.splice(i, 1); if (listenAt === i) listenAt = null; else if (listenAt > i) listenAt--; }
  else if (!connects(p)) { status("Touch the probe to a wire, a pin or a label."); return; }
  else { if (probes.length === LETTERS.length) { probes.shift(); listenAt = listenAt ? listenAt - 1 : null; } probes.push(p); status(""); }
  refresh();
}
function benchPanel() {
  const el = $("repair");
  if (!bench) { el.hidden = true; return; }
  el.hidden = false;
  if (bench.kind === "practice") return practicePanel(el);
  const d = bench.data, f = d.faults[bench.index], n = d.faults.length;
  const ref = d.reference.map((r) => {
    const [pid, pin] = r.pin.split("."), pins = model.good?.parts[pid]?.pins, node = pins ? (Array.isArray(pins) ? pins[+pin] : pins[pin]) : null;
    const v = node === "gnd" ? 0 : model.goodOp?.[node];
    return `<tr><td>${esc(r.name)}</td><td>${v === undefined ? "–" : volts(v)}</td></tr>`;
  }).join("");
  const fixed = fixedBefore(bench.name).size;
  const noun = d.noun[0].toUpperCase() + d.noun.slice(1);
  let h = `<h2>Repair bench <span class="kind">${esc(noun)} ${bench.index + 1} of ${n}${fixed ? ` · ${fixed} fixed` : ""}</span></h2>
    <p class="ticket"><b>The customer says:</b> “${esc(f.complaint)}”</p>`;
  if (bench.fixed) {
    h += `<div class="verdict good" role="status"><p><b>Fixed.</b> ${bench.tries ? `It took ${bench.tries + 1} replacements.` : "First time, no parts wasted."}</p><p>${esc(f.explain)}</p></div>` + deeper();
    h += bench.index + 1 < n ? `<p><button class="go" data-next="1">Next ${esc(d.noun)}</button></p>` : `<p><b>All ${n} fixed.</b> That's the core of every repair: check the power, check the bias against a working one, then follow the signal. <a href="course.html">Back to the course map</a></p>`;
  } else {
    if (bench.index === 0) h += `<p>${esc(d.intro)}</p>`;
    h += `<p class="small">Use the <b>Meter</b>: DC volts with the power on, resistance and diode test with it off, and Listen to trace the signal. Then pick the part you think failed and replace it.</p>`;
    if (bench.verdict) h += `<div class="verdict" role="status"><p>${esc(bench.verdict)}</p></div>`;
    if (bench.hint) h += `<p class="hint"><b>Hint:</b> ${esc(f.hint)}</p>`;
    else h += `<p><button class="link" data-hint="1">I'm stuck: give me a hint</button></p>`;
  }
  h += `<details${bench.index === 0 && !bench.fixed ? " open" : ""}><summary>What a working one reads</summary><p class="small">Like the voltages printed on a service manual's schematic: measured to ground, no note playing, with the knobs where they are now.</p>
    <table class="readings"><tbody>${ref}</tbody></table></details>
    <p><button data-good="1" aria-pressed="${hearGood}">Hear a working one</button></p>`;
  el.innerHTML = h;
}
const fixedBefore = (name) => new Set(Object.keys(self.Progress.read().lessons["repair:" + name]?.answered || {}));
function courseLine(item, title) { // the lesson line under the brand: where this page sits in the course
  $("where").innerHTML = `${item ? `Module ${item.module} · Lesson ${item.number}: ` : ""}<b>${esc(title)}</b> · <a href="course.html">Course map</a>`;
}
function replace(pid) {
  const f = bench.data.faults[bench.index], id = "repair:" + bench.name;
  if (pid === f.part || f.accept?.includes(pid)) { // `accept`: replacing this fixes it too, like the other half of the same chip
    bench.fixed = true; bench.verdict = null; selected = null;
    self.Progress.answered(id, String(bench.index));
    if (fixedBefore(bench.name).size === bench.data.faults.length) self.Progress.finished(id, "done");
  }
  else {
    bench.tries++;
    bench.verdict = `You fitted a new ${pid}, but the ${bench.data.noun} still has the same problem. That part was fine. Swapping parts until it works gets expensive: measure first, and replace what the readings point to.`;
    if (bench.tries >= 2) bench.hint = true;
  }
  refresh();
}
async function openRepair(name) {
  let lesson, data;
  try {
    [lesson, data] = await Promise.all([`lessons/${encodeURIComponent(name)}.json`, `lessons/repair-${encodeURIComponent(name)}.json`].map(async (u) => { const r = await fetch(u); if (!r.ok) throw Error(r.status); return r.json(); }));
  } catch { return status("The repair bench couldn't load. Check your connection and reload the page."); }
  await self.Progress.sync().catch(() => false); // signed in: pick up what you fixed on another device
  const before = fixedBefore(name), next = data.faults.findIndex((_, i) => !before.has(String(i)));
  bench = { kind: "repair", name, data, circuit: lesson.circuit, index: next < 0 ? 0 : next, tries: 0, fixed: false, hint: false, verdict: null };
  document.body.classList.add("repairing");
  courseLine(course.find((l) => l.repair === name), data.title);
  const welcome = !before.size ? "" : next < 0 ? `You've fixed all ${data.faults.length} before. Here they are again.` : `Welcome back: you've fixed ${before.size} of ${data.faults.length}. Picking up at ${data.noun} ${next + 1}.`;
  document.title = `${data.title} · Your Brain on Gain`;
  load(fromLesson(lesson), null, welcome);
  setTool("probe");
}
async function openPractice(name) {
  let lesson, data;
  try {
    [lesson, data] = await Promise.all([`lessons/${encodeURIComponent(name)}.json`, `lessons/practice-${encodeURIComponent(name)}.json`].map(async (u) => { const r = await fetch(u); if (!r.ok) throw Error(r.status); return r.json(); }));
  } catch { return status("The practice couldn't load. Check your connection and reload the page."); }
  await self.Progress.sync().catch(() => false);
  const id = "practice:" + name, before = doneBefore(id), next = data.tasks.findIndex((_, i) => !before.has(String(i)));
  bench = { kind: "practice", name, data, circuit: lesson.circuit, index: next < 0 ? 0 : next, done: false, reading: null };
  document.body.classList.add("repairing");
  courseLine(course.find((l) => l.practice === name), data.title);
  document.title = `${data.title} · Your Brain on Gain`;
  const welcome = !before.size ? "" : next < 0 ? `You've done all ${data.tasks.length} before. Here they are again.` : `Welcome back: picking up at task ${next + 1}.`;
  load(fromLesson(lesson), null, welcome);
  setTool("probe");
}
function readout() {
  const el = $("readout"), rows = model.readings;
  el.hidden = !rows.length && !leads.length && tool !== "probe";
  if (el.hidden) return;
  let h = `<h2>Meter</h2><span class="group modes" role="group" aria-label="Meter setting">${Object.entries(MODES).map(([k, m]) => `<button data-mode="${k}" aria-pressed="${k === meterMode}">${m.name}</button>`).join("")}</span>`;
  if (meterMode === "volts") {
    h += `<p class="small">Power on, black lead on ground, no note playing. Signal is how much bigger the guitar's signal is at that point, for a quiet note at 1 kHz.</p>`;
    if (!rows.length) { el.innerHTML = h + `<p>Touch the red lead to any wire, pin or label.</p>`; return; }
    h += `<table class="readings"><thead><tr><th scope="col">Probe</th><th scope="col">Volts</th><th scope="col">Signal</th><th scope="col">Touching</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>`;
    rows.forEach((r, i) => {
      const ok = r.volts !== undefined;
      h += `<tr><td><b>${r.letter}</b></td><td>${ok ? volts(r.volts) : "–"}</td><td>${ok ? times(r.gain) : "–"}</td><td>${esc(r.touching)}</td>
        <td class="acts"><button data-listen="${i}" aria-pressed="${listenAt === i}"${ok && r.node !== "gnd" ? "" : " disabled"}>Listen</button><button class="link" data-unprobe="${i}">Remove</button></td></tr>`;
    });
    h += `</tbody></table>`;
  } else {
    const what = { ohms: "the resistance between the leads: everything connected between them, not just the part you're touching", continuity: "whether the leads are joined: it beeps below 50 Ω", diode: "the voltage it takes to push a little current from the red lead to the black: about 0.5 to 0.7 V across a working silicon junction, 0 across a short, OL if nothing conducts" }[meterMode];
    h += `<p class="small"><b>Power off:</b> the battery's out and the guitar's unplugged. This shows ${what}.</p>`;
    const touching = (p) => (p ? esc(touchingAt(p)) : "–");
    const shown = leads.length === 2 && model.doc ? M.show(meterMode, model.lead) : "–";
    h += `<p class="display" aria-live="polite">${shown}</p>
      <dl class="leads"><dt class="red">Red</dt><dd>${touching(leads[0])}</dd><dt class="black">Black</dt><dd>${touching(leads[1])}</dd></dl>
      <p class="row"><button data-swap="1"${leads.length === 2 ? "" : " disabled"}>Swap the leads</button><button class="link" data-clearleads="1"${leads.length ? "" : " disabled"}>Take the leads off</button></p>`;
  }
  if (!model.doc && !model.pending) h += `<p class="small">No readings until the problems under Check are fixed.</p>`;
  el.innerHTML = h;
}
const touchingAt = (p) => touching(model.netAt(p));

// ---------- the sheet ----------
const sheet = $("sheet");
function fit() { // grow the sheet so nothing is near its edge
  const d = design.drawing, xs = [], ys = [];
  const add = ([x, y]) => { xs.push(x); ys.push(y); };
  for (const w of d.wires) for (let i = 0; i < w.length; i += 2) add([w[i], w[i + 1]]);
  for (const q of pinList()) add(q.p);
  for (const p of [...d.grounds, ...d.labels]) add(p);
  const W = Math.max(d.size[0], 1000, ...xs.map((x) => Math.ceil((x + 80) / 100) * 100)), H = Math.max(d.size[1], 400, ...ys.map((y) => Math.ceil((y + 120) / 100) * 100));
  d.size = [W, H];
}
function draw() {
  const d = design.drawing, [W, H] = d.size;
  sheet.setAttribute("viewBox", `0 0 ${W} ${H}`);
  let hit = "";
  d.wires.forEach((w, i) => { let p = `M${w[0]} ${w[1]}`; for (let k = 2; k < w.length; k += 2) p += `L${w[k]} ${w[k + 1]}`; hit += `<path d="${p}" data-wire="${i}" class="hit" fill="none" stroke="transparent" stroke-width="14" stroke-linecap="round"/>`; });
  d.labels.forEach(([x, y], i) => { hit += `<circle cx="${x}" cy="${y}" r="14" data-label="${i}" class="hit" fill="transparent"/>`; });
  d.grounds.forEach(([x, y], i) => { hit += `<rect x="${x - 16}" y="${y - 4}" width="32" height="26" data-ground="${i}" class="hit" fill="transparent"/>`; });
  const hot = new Set(selected?.type === "part" ? [selected.id] : []);
  const values = Object.fromEntries(Object.entries(design.parts).filter(([, p]) => p.kind === "pot").map(([pid, p]) => [pid, p.position]));
  let s = `<defs><pattern id="grid" width="${GRID * 2}" height="${GRID * 2}" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="var(--grid)"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#grid)" class="paper"/>`;
  s += D.circuit(d, model.parts, { values, hot, valueText, between: hit });
  // the selection
  if (selected?.type === "wire" && d.wires[selected.i]) { const w = d.wires[selected.i]; let p = `M${w[0]} ${w[1]}`; for (let k = 2; k < w.length; k += 2) p += `L${w[k]} ${w[k + 1]}`; s += D.ln(p, Y, 4, 'pointer-events="none"'); }
  if (selected?.type === "label" && d.labels[selected.i]) s += `<circle cx="${d.labels[selected.i][0]}" cy="${d.labels[selected.i][1]}" r="9" fill="none" stroke="${Y}" stroke-width="3" pointer-events="none"/>`;
  if (selected?.type === "ground" && d.grounds[selected.i]) s += `<circle cx="${d.grounds[selected.i][0]}" cy="${d.grounds[selected.i][1] + 9}" r="17" fill="none" stroke="${Y}" stroke-width="3" pointer-events="none"/>`;
  // where the problems are
  for (const [x, y] of model.marks) s += `<circle cx="${x}" cy="${y}" r="11" fill="none" stroke="${RED}" stroke-width="3" stroke-dasharray="4 3" pointer-events="none"/>`;
  // drawing a wire: every pin to aim at, and the wire so far
  if (tool === "wire") for (const q of pinList()) s += `<circle cx="${q.p[0]}" cy="${q.p[1]}" r="4.5" fill="none" stroke="${Y}" stroke-width="2" pointer-events="none"/>`;
  if (wiring) {
    const pts = pointer ? [...wiring, ...route(wiring.at(-1), snapWire(pointer))] : wiring;
    s += D.ln("M" + pts.map((p) => p.join(" ")).join("L"), Y, 2.5, 'stroke-dasharray="6 4" pointer-events="none"');
  }
  if (tool === "wire" && pointer) { const p = snapWire(pointer); s += `<circle cx="${p[0]}" cy="${p[1]}" r="6" fill="${Y}" pointer-events="none"/>`; }
  // the probe's readings
  if (meterMode !== "volts") leads.forEach(([x, y], i) => {
    const red = i === 0, tag = red && leads.length === 2 ? M.show(meterMode, model.lead) : red ? "red" : "black", w = tag.length * 8.4 + 14;
    s += `<g class="lead" pointer-events="none"><circle cx="${x}" cy="${y}" r="7" fill="${red ? RED : "#111"}" stroke="var(--surface)" stroke-width="2"/>` +
      `<text x="${x}" y="${y + 4.5}" fill="#fff" font-size="12" font-weight="800" text-anchor="middle">${red ? "+" : "−"}</text>` +
      (red && leads.length === 2 ? `<rect x="${x + 12}" y="${y - 38}" width="${w}" height="23" rx="5" fill="var(--yellow)"/><text x="${x + 19}" y="${y - 21}" fill="var(--on-yellow)" font-size="14" font-weight="700">${tag}</text>` : "") + `</g>`;
  });
  if (meterMode === "volts") model.readings.forEach((r, i) => {
    const [x, y] = r.at, tag = `${r.letter} ${r.volts !== undefined ? volts(r.volts) : "–"}`, w = tag.length * 8.4 + 14;
    s += `<g class="probe" pointer-events="none"><path d="M${x} ${y}L${x + 12} ${y - 16}" stroke="${RED}" stroke-width="2.5"/><circle cx="${x}" cy="${y}" r="5" fill="${RED}"/>` +
      `<rect x="${x + 10}" y="${y - 38}" width="${w}" height="23" rx="5" fill="${listenAt === i ? "var(--ink)" : "var(--yellow)"}"/><text x="${x + 17}" y="${y - 21}" fill="${listenAt === i ? "var(--surface)" : "var(--on-yellow)"}" font-size="14" font-weight="700">${tag}</text></g>`;
  });
  // the part about to be placed
  if (ghost?.g) s += `<g opacity=".55" pointer-events="none">${D.circuit({ parts: { [ghost.id]: ghost.g } }, { [ghost.id]: simPart(ghost.id, ghost.part) }, { values: { [ghost.id]: 0.5 } })}</g>`;
  if (ghost?.mark) s += `<g pointer-events="none">${ghost.mark}</g>`;
  sheet.innerHTML = s;
  sheet.dataset.tool = tool;
  $("bench").classList.toggle("tall", sheet.getBoundingClientRect().height > innerHeight - 220); // too tall to pin beside the panel: let it scroll
  $("hint").innerHTML = hint();
}
function hint() {
  if (tool === "probe" && meterMode !== "volts") return "Put the red lead on a wire, pin or label, then the black lead. Click again to move them.";
  if (tool === "probe") return "Touch the red lead to any wire, pin or label to read its voltage. Touch a reading again to take the lead off.";
  if (bench) return "Pick a part to read what it does or to replace it. Switch to Meter (M) to measure.";
  if (tool === "wire") return wiring ? "Click to turn a corner. Click a pin or another wire to finish, or press Esc." : "Click a pin or a wire end to start a wire. Wires that cross don't connect; a wire that ends on another one does.";
  if (KINDS[tool]) return `Click to place a ${KINDS[tool].name.toLowerCase()}. Press R to turn it first.`;
  if (tool === "ground") return "Click on a wire end or pin to connect it to ground.";
  if (tool === "label" || tool === "out") return "Click on a wire end or pin. Every label with the same text is the same point, so you don't need to draw a wire there.";
  return "Pick a part from the toolbar and click to place it. Drag parts to move them; their wires follow. Select a part to choose its value.";
}

// Geometry.
const snap = ([x, y]) => [Math.round(x / GRID) * GRID, Math.round(y / GRID) * GRID];
function where(e) { const p = sheet.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(sheet.getScreenCTM().inverse()); return [q.x, q.y]; }
function points() { // everything a wire can end on
  const d = design.drawing, out = pinList().map((q) => q.p);
  for (const w of d.wires) for (let i = 0; i < w.length; i += 2) out.push([w[i], w[i + 1]]);
  for (const [x, y] of [...d.labels, ...d.grounds]) out.push([x, y]);
  return out;
}
function segments() { const out = []; for (const w of design.drawing.wires) for (let i = 0; i + 3 < w.length; i += 2) out.push([[w[i], w[i + 1]], [w[i + 2], w[i + 3]]]); return out; }
function onSegment(p, [a, b]) { return (b[0] - a[0]) * (p[1] - a[1]) === (b[1] - a[1]) * (p[0] - a[0]) && Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]); }
function snapWire(raw) { // the nearest pin or wire point, else a point on a wire, else the grid
  let best = null, dist = 10;
  for (const p of points()) { const d = Math.hypot(p[0] - raw[0], p[1] - raw[1]); if (d < dist) { dist = d; best = p; } }
  if (best) return best;
  const g = snap(raw);
  for (const [a, b] of segments()) {
    if (a[0] === b[0] && Math.abs(raw[0] - a[0]) < 7 && g[1] >= Math.min(a[1], b[1]) && g[1] <= Math.max(a[1], b[1])) return [a[0], g[1]];
    if (a[1] === b[1] && Math.abs(raw[1] - a[1]) < 7 && g[0] >= Math.min(a[0], b[0]) && g[0] <= Math.max(a[0], b[0])) return [g[0], a[1]];
  }
  return g;
}
const connects = (p) => points().some((q) => same(p, q)) || segments().some((s) => onSegment(p, s));
function route(a, b) { // right-angled: along the longer way first
  if (a[0] === b[0] || a[1] === b[1]) return [b];
  return Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? [[b[0], a[1]], b] : [[a[0], b[1]], b];
}
function tidy(w) { // drop repeated points and corners that aren't corners
  const pts = [];
  for (let i = 0; i < w.length; i += 2) { const p = [w[i], w[i + 1]]; if (!pts.length || !same(pts.at(-1), p)) pts.push(p); }
  for (let i = pts.length - 2; i > 0; i--) { const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]]; if ((b[0] - a[0]) * (c[1] - b[1]) === (b[1] - a[1]) * (c[0] - b[0])) pts.splice(i, 1); }
  return pts.length < 2 ? null : pts.flat();
}
// Move wire ends that sat on moved points, keeping the wire square: the next corner moves with them.
function stretch(w, moves) {
  const pts = []; for (let i = 0; i < w.length; i += 2) pts.push([w[i], w[i + 1]]);
  const to = pts.map((p) => moves.get(key(p)));
  if (to[0] && to.at(-1) && pts.length === 2 || to.every(Boolean)) return pts.map((p, i) => to[i] || p).flat();
  const out = pts.map((p) => [...p]);
  for (const end of [0, pts.length - 1]) {
    const n = to[end];
    if (!n) continue;
    const near = end === 0 ? 1 : pts.length - 2, a = pts[end], b = pts[near], fixed = near === 0 || near === pts.length - 1;
    out[end] = [...n];
    if (same(n, a)) continue;
    if (fixed) { // a straight wire to something that stayed put: jog at the moved end, so the line stays where it was
      const b2 = out[near], corner = a[1] === b[1] ? [n[0], b2[1]] : [b2[0], n[1]];
      if (!same(corner, n) && !same(corner, b2)) out.splice(end === 0 ? 1 : out.length - 1, 0, corner);
    } else if (a[1] === b[1]) out[near][1] = n[1];
    else if (a[0] === b[0]) out[near][0] = n[0];
  }
  return out.flat();
}
function moveWiresWith(moves) {
  const d = design.drawing;
  d.wires = d.wires.map((w) => tidy(stretch(w, moves))).filter(Boolean);
  for (const list of [d.labels, d.grounds]) for (const l of list) { const n = moves.get(key(l)); if (n) { l[0] = n[0]; l[1] = n[1]; } }
}
function shift(g, dx, dy) { // a part's place, moved
  const m = ([x, y]) => [x + dx, y + dy], out = JSON.parse(JSON.stringify(g));
  if (g.at) out.at = m(g.at);
  if (g.from) { out.from = m(g.from); out.to = m(g.to); }
  if (g.wiper) { out.wiper.reach += g.from[0] === g.to[0] ? dx : dy; out.wiper.then = (g.wiper.then || []).map(m); }
  return out;
}
function turn(g) { // a quarter turn clockwise about the middle
  const c = [(g.from[0] + g.to[0]) / 2, (g.from[1] + g.to[1]) / 2], r = ([x, y]) => [c[0] - (y - c[1]), c[1] + (x - c[0])];
  const out = { ...JSON.parse(JSON.stringify(g)), from: r(g.from), to: r(g.to) };
  delete out.label;
  if (g.wiper) {
    const vertical = g.from[0] === g.to[0], reach = r(vertical ? [g.wiper.reach, c[1]] : [c[0], g.wiper.reach]);
    out.wiper = { side: { down: "left", up: "right", right: "down", left: "up" }[g.wiper.side] || "down", reach: vertical ? reach[1] : reach[0], then: (g.wiper.then || []).map(r) };
  }
  return out;
}
// How a transformer is drawn: how many windings sit left of its core, and what each high-voltage one gives from 120 V
function transformerPlace(p) {
  const w = cat.transformer[p.part].simulation.windings, power = p.windings.includes("high1");
  return { left: familyOf(p.part).left, tags: power ? p.windings.map((n) => `${n === "primary" ? 120 : Math.round((w[n].turns * 120) / 10) * 10} V`) : [] };
}
function place(kind, at) { // where a new part goes, centred on `at`
  const [x, y] = at;
  if (PLACED_AS[kind]) return { at: [x, y], ...transformerPlace(KINDS[kind].make()) };
  if (CENTRED.includes(kind)) return { at: [x, y] };
  if (kind === "battery" || kind === "input" || kind === "source" || kind === "mains") return { from: [x, y - 30], to: [x, y + 30] };
  if (kind === "pot") return { from: [x - 40, y], to: [x + 40, y], wiper: { side: "down", reach: y + 30, then: [[x, y + 30]] } };
  return { from: [x - 30, y], to: [x + 30, y] };
}
function freshId(prefix) { let n = 1; while (design.parts[prefix + n]) n++; return prefix + n; }

// ---------- changes, undo, drafts ----------
function change(fn, keepFuture = false) {
  undos.push(JSON.stringify(design));
  if (undos.length > 200) undos.shift();
  if (!keepFuture) redos = [];
  fn();
  dirty = true;
  refresh();
  keepDraft();
}
function undo() { if (!undos.length) return; redos.push(JSON.stringify(design)); design = JSON.parse(undos.pop()); selected = null; dirty = true; refresh(); keepDraft(); }
function redo() { if (!redos.length) return; undos.push(JSON.stringify(design)); design = JSON.parse(redos.pop()); selected = null; dirty = true; refresh(); keepDraft(); }
function keepDraft(extra = {}) { if (bench) return; try { localStorage.setItem(DRAFT, JSON.stringify({ design, savedId, dirty, ...extra })); } catch { /* storage off: no draft */ } }
function readDraft() { try { return JSON.parse(localStorage.getItem(DRAFT)); } catch { return null; } }
function load(d, id = null, msg = "") {
  if (location.search && !bench) window.history.replaceState(null, "", location.pathname); // a reload brings back this draft, not the link it came from
  design = d; savedId = id; dirty = false; probes = []; listenAt = null; leads = []; model.readings = []; undos = []; redos = []; selected = null; wiring = null; ghost = null; setTool("select");
  $("name").value = design.name;
  $("level").value = String(design.input_volts);
  refresh(); keepDraft(); status(msg);
}
function refresh() {
  analyse(); fit(); draw(); benchPanel(); inspector(); knobs(); readout(); problems(); parts(); curve(); sound();
  $("undo").disabled = !undos.length; $("redo").disabled = !redos.length;
  $("rotate").disabled = !(selected?.type === "part" && design.drawing.parts[selected.id]?.from) && !(KINDS[tool] && !CENTRED.includes(tool));
  $("delete").disabled = !selected;
  $("save").textContent = dirty || !savedId ? "Save" : "Saved";
  drawPlayer();
}
function status(t) { $("status").textContent = t; }

// ---------- the panel ----------
function options(list, current, show) { return list.map((v) => `<option value="${v}"${P.same(v, current) ? " selected" : ""}>${esc(show(v))}</option>`).join(""); }
function inspector() {
  const el = $("inspector");
  if (bench) {
    if (selected?.type !== "part") { el.innerHTML = `<h2>Parts</h2><p>Pick a part on the drawing to read what it does, or to replace it.</p>`; return; }
    const pid = selected.id, p = design.parts[pid], v = valueOf(pid);
    let h = `<h2>${esc(pid)} <span class="kind">${esc(kindName(p))}</span></h2>${p.why ? `<p>${esc(p.why)}</p>` : ""}`;
    if (v) h += `<p class="small">The drawing says ${esc(v)}. That's what should be there; your meter says what's really going on.</p>`;
    h += self.Pins.explain({ ...p, pinout: pinoutOf(p) }, design.drawing.parts[pid]?.unit);
    h += p.kind === "input" || p.stand_in ? `<p class="small">Not part of the pedal, so it can't be the fault.</p>`
      : bench.fixed || bench.kind === "practice" ? "" : `<p><button class="go" data-replace="${esc(pid)}">Replace ${esc(pid)}</button></p>`;
    el.innerHTML = h;
    return;
  }
  if (!selected) {
    el.innerHTML = `<h2>${esc(design.name)}</h2><p>Every part here is one you can buy, in the values it's made in. Select a part to change it; its wires follow when you drag it.</p>
      <p class="small">Shortcuts: W wire, M meter, R turn, Delete, Esc to stop, Ctrl+Z undo. Arrow keys move a selected part.</p>`;
    return;
  }
  if (selected.type === "wire") { el.innerHTML = `<h2>A wire</h2><p>Joins everything along it. Where three or more things meet, the editor puts a dot.</p><p><button data-act="delete">Delete this wire</button></p>`; return; }
  if (selected.type === "ground") { el.innerHTML = `<h2>Ground</h2><p>The battery's minus side. Every ground symbol is the same point.</p><p><button data-act="delete">Delete</button></p>`; return; }
  if (selected.type === "label") {
    const [, , t, a] = design.drawing.labels[selected.i], names = [...new Set(["+9 V", "4.5 V", "Out", ...design.drawing.labels.map((l) => l[2])])];
    el.innerHTML = `<h2>Label</h2><p>Connects without a wire: every label with the same text is one point. <b>Out</b> is where the pedal's signal leaves.</p>
      <div class="field"><label for="labeltext">Text</label><input id="labeltext" data-field="label" list="labelnames" value="${esc(t)}" maxlength="40"><datalist id="labelnames">${names.map((n) => `<option value="${esc(n)}">`).join("")}</datalist></div>
      <div class="field"><label for="labelside">Text sits</label><select id="labelside" data-field="anchor">${[["start", "Right of the point"], ["end", "Left of the point"], ["above", "Above"], ["below", "Below"]].map(([v, n]) => `<option value="${v}"${v === a ? " selected" : ""}>${n}</option>`).join("")}</select></div>
      <p><button data-act="delete">Delete</button></p>`;
    return;
  }
  const pid = selected.id, p = design.parts[pid], g = design.drawing.parts[pid];
  let h = `<h2>${esc(pid)} <span class="kind">${esc(kindName(p))}</span></h2>`;
  if (p.why) h += `<p>${esc(p.why)}</p>`;
  h += `<div class="field"><label for="short">Name on the drawing</label><input id="short" data-field="short" value="${esc(g.short ?? "")}" maxlength="24"></div>`;
  if (p.stand_in) h += `<p class="small"><b>A stand-in:</b> ${esc(p.stand_in)} It isn't on the parts list, and its value stays as the lesson set it.</p>`;
  else if (p.kind === "resistor") h += field("Value", "value", options(cat.resistor.values, p.value, (v) => P.show("resistor", v)), true);
  else if (p.kind === "capacitor") {
    const t = P.capacitorType(p);
    h += `<div class="field"><label for="f-type">Type</label><select id="f-type" data-field="type">${Object.keys(cat.capacitor).map((k) => `<option value="${k}"${k === t ? " selected" : ""}>${k[0].toUpperCase() + k.slice(1)}</option>`).join("")}</select></div>`;
    h += field("Value", "value", options(cat.capacitor[t].values, p.value, (v) => P.show("capacitor", v)), true);
    h += `<p class="small">${esc(cat.capacitor[t].description)}. ${esc(cat.capacitor[t].note || "")}</p>`;
  } else if (p.kind === "pot") {
    h += field("Track", "value", options(cat.pot.values, p.value, (v) => P.show("pot", v)), true);
    h += `<div class="field"><label for="f-taper">Taper</label><select id="f-taper" data-field="taper">${Object.entries(cat.pot.tapers).map(([k, letter]) => `<option value="${k}"${k === (p.taper || "linear") ? " selected" : ""}>${letter}: ${k}</option>`).join("")}</select></div>`;
    h += `<p class="small">The knob itself is under the circuit's knobs, below.</p>`;
  } else if (p.kind === "battery") h += field("Voltage", "value", options(cat.battery.values, p.value, (v) => P.show("battery", v)));
  else if (p.kind === "mains") {
    h += field("Voltage", "value", options(MAINS_VALUES.includes(p.value) ? MAINS_VALUES : [...MAINS_VALUES, p.value].sort((a, b) => a - b), p.value, (v) => `${v} V`));
    h += field("Frequency", "freq", options([50, 60], p.freq, (v) => `${v} Hz`));
    h += `<p class="small">Wire one side to the power transformer's first winding, and the other side and that winding's far end to ground. A real amp has a fuse and a switch here, and its chassis goes to the wall's safety earth. The transformers in the catalog are made for 120 V. <b>Wall voltage can kill:</b> this drawing is for studying an amp, not a plan to build one from.</p>`;
  } else if (p.kind === "transformer") {
    const e = cat.transformer[p.part], f = familyOf(p.part), alike = Object.keys(cat.transformer).filter((n) => (f?.name.startsWith("Output") ? familyOf(n)?.name.startsWith("Output") : familyOf(n) === f));
    h += `<div class="field"><label for="f-part">Part</label><select id="f-part" data-field="part">${alike.map((n) => `<option value="${n}"${n === p.part ? " selected" : ""}>${n}</option>`).join("")}</select></div>`;
    if (e) h += `<p class="small">${esc(e.description)}. ${esc(e.note || "")}</p>`;
    h += `<p class="small">${f?.name === "Choke" ? "One winding on a core: it lets the supply's steady current through and holds back its ripple."
      : f?.name === "Power transformer" ? "On the left, the wall's winding. On the right, the two halves of the high-voltage winding: ground the point where they meet, and take each far end to a plate of the rectifier. Its heater windings aren't drawn, since tubes here are always warm."
      : f?.left === 2 ? "On the left, the tubes' winding: a plate at each end, and the high voltage where the halves meet. On the right, the speaker's: ground one end." : "On the left, the tube's winding: its plate at one end, the high voltage at the other. On the right, the speaker's: ground one end."} The dots mark each winding's start. <b>A real one carries hundreds of volts.</b></p>`;
  } else if (SEMIS.includes(p.kind)) {
    const list = Object.keys(cat[p.kind]), e = cat[p.kind][p.part];
    h += `<div class="field"><label for="f-part">Part</label><select id="f-part" data-field="part">${p.part ? "" : `<option value="">${esc(p.model?.name || "?")}</option>`}${list.map((n) => `<option value="${n}"${n === p.part ? " selected" : ""}>${n}</option>`).join("")}</select></div>`;
    if (e) h += `<p class="small">${esc(e.description)}. ${esc(e.note || "")}</p>`;
    if (e?.channels === 2) h += field("Which half", "unit", [1, 2].map((u) => `<option value="${u}"${u === (g.unit || 1) ? " selected" : ""}>${u === 1 ? "First" : "Second"} half (pins ${Object.values(e.pins).filter(Array.isArray).map((n) => n[u - 1]).sort((a, b) => a - b).join(", ")})</option>`).join(""));
    if (p.kind === "opamp") {
      h += `<div class="field"><label for="f-power">Power from the label</label><input id="f-power" data-field="power" value="${esc(g.power || "+9 V")}" maxlength="40"></div>`;
      h += `<p><button data-act="flip">Swap the + and − inputs</button></p>`;
    }
  } else if (p.kind === "input") h += `<p class="small">Your guitar. Choose how hot its pickups are next to Play.</p>`;
  else if (p.kind === "source" && p.value > 9) {
    h += field("Voltage", "value", options(HT_VALUES.includes(p.value) ? HT_VALUES : [...HT_VALUES, p.value].sort((a, b) => a - b), p.value, (v) => `${v} V`));
    h += `<p class="small">An ideal high-voltage supply, so you can study a tube stage on its own. A real amp makes it from the wall socket with a transformer, a rectifier and big filter capacitors, which you can draw here too. It isn't on the parts list. <b>Hundreds of volts can kill:</b> on a real amp, this is the part of the circuit to treat with the most respect.</p>`;
  } else if (p.kind === "source" && p.value < 0) h += `<p class="small">An ideal ${+p.value.toPrecision(3)} V supply that holds the power tubes' grids below their cathodes. A real amp makes it from its own winding on the power transformer, a rectifier and a filter. It isn't on the parts list.</p>`;
  else if (p.kind === "source") h += `<p class="small">An ideal ${+p.value.toPrecision(3)} V supply, so the lessons can skip building one. A real pedal makes it from the battery with two resistors and a capacitor, as in lesson 10. It isn't on the parts list.</p>`;
  if (p.kind === "pot" || SEMIS.includes(p.kind)) h += self.Pins.explain({ ...p, pinout: pinoutOf(p) }, g.unit);
  h += `<p class="row">${g.from ? `<button data-act="rotate">Turn</button>` : ""}<button data-act="delete">Delete ${esc(pid)}</button></p>`;
  el.innerHTML = h;
}
function field(label, name, opts, steps = false) {
  const sel = `<select id="f-${name}" data-field="${name}">${opts}</select>`;
  return `<div class="field"><label for="f-${name}">${label}</label>${steps ? `<span class="stepper"><button data-step="-1" aria-label="One value lower">‹</button>${sel}<button data-step="1" aria-label="One value higher">›</button></span>` : sel}</div>`;
}
function knobs() {
  const pots = Object.entries(design.parts).filter(([, p]) => p.kind === "pot");
  $("knobs").hidden = !pots.length;
  const was = document.activeElement?.dataset?.knob;
  $("knobs").innerHTML = `<h2>Knobs</h2>` + pots.map(([pid, p]) => {
    const name = design.drawing.parts[pid]?.short || pid, at = (p.position * 10).toFixed(1);
    return `<div class="ctl"><label class="top" for="k-${pid}"><span>${esc(name)}</span><output id="ko-${pid}">${at}</output></label>
      <input type="range" id="k-${pid}" data-knob="${pid}" min="0" max="1000" value="${Math.round(p.position * 1000)}" aria-valuetext="${at} of 10"></div>`;
  }).join("");
  if (was) $("k-" + was)?.focus();
}
function problems() {
  const list = model.problems;
  if (!list.length && model.pending) { $("problems").innerHTML = `<li class="wait">The drawing is complete. Switching the amp on and letting it settle…</li>`; return; }
  $("problems").innerHTML = list.length ? list.map((p, i) => `<li>${p.at ? `<button class="link" data-problem="${i}">Show</button> ` : ""}${esc(p.text)}</li>`).join("")
    : `<li class="ok">The drawing is complete and the circuit works out. Press Play to hear it.</li>`;
}
function parts() {
  const rows = model.bom;
  $("bom").innerHTML = rows.length ? `<table class="bom"><thead><tr><th>Qty</th><th>Part</th><th>What it is</th><th>Where</th></tr></thead><tbody>` +
    rows.map((r) => `<tr><td>${r.quantity}</td><td><b>${esc(r.part)}</b></td><td>${esc(r.description)}${r.note ? `<br><span class="small">${esc(r.note)}</span>` : ""}</td><td>${esc(r.refs.join(", "))}</td></tr>`).join("") + `</tbody></table>`
    : `<p class="small">No parts yet.</p>`;
  $("csv").disabled = !rows.length;
  const off = Object.entries(design.parts).filter(([, p]) => !P.isPart(p)).map(([pid, p]) => p.kind === "input" ? `${pid} (your guitar)` : p.kind === "mains" ? `${pid} (the wall socket; the cord, fuse and switch are yours to choose)` : p.kind === "source" && p.value > 9 ? `${pid} (an ideal high-voltage supply; a real amp builds one from a transformer, rectifier and filter capacitors)` : p.kind === "source" && p.value < 0 ? `${pid} (an ideal bias supply; a real amp builds one from a transformer winding, a rectifier and a filter)` : p.kind === "source" ? `${pid} (an ideal reference; see lesson 10 to build one)` : `${pid} (a stand-in)`);
  $("notlisted").textContent = `Not on the list: ${off.length ? off.join(", ") + ", and " : ""}the jacks, footswitch, battery clip, enclosure and wire.`;
}
function curve() {
  const W = 600, H = 230, x0 = 44, x1 = W - 10, y0 = 12, y1 = H - 30;
  if (!model.doc) { $("curve").innerHTML = D.tx(W / 2, H / 2, (model.pending ? "Switching the amp on…" : "Fix the problems listed under Check to see the curve."), SOFT, "middle", 15); return; }
  const db = model.gain.map((g) => 20 * Math.log10(Math.max(g, 1e-9))), hi = Math.max(10, Math.ceil(Math.max(...db) / 10) * 10), lo = hi - 50;
  const X = (f) => x0 + (x1 - x0) * Math.log(f / FREQS[0]) / Math.log(FREQS.at(-1) / FREQS[0]);
  const Yv = (d) => y0 + (y1 - y0) * (hi - Math.max(lo, Math.min(hi, d))) / (hi - lo);
  let s = "";
  for (let d = hi; d >= lo; d -= 10) s += D.ln(`M${x0} ${Yv(d)}H${x1}`, "var(--grid)", 1) + D.tx(x0 - 6, Yv(d) + 5, d ? d : "0 dB", SOFT, "end", 12);
  for (const f of [100, 1000, 10000]) s += D.ln(`M${X(f)} ${y0}V${y1}`, "var(--grid)", 1) + D.tx(X(f), y1 + 18, f >= 1000 ? f / 1000 + " kHz" : f + " Hz", SOFT, "middle", 12);
  s += D.ln("M" + FREQS.map((f, i) => `${X(f).toFixed(1)} ${Yv(db[i]).toFixed(1)}`).join("L"), "var(--mine)", 3.5);
  $("curve").innerHTML = s;
}

// ---------- sound ----------
const pool = self.Pool.make(() => say("The sound engine couldn't start. Reload the page to try again."));
const player = self.Player.make({ pool, onHeld: () => {
  playing = null; drawPlayer();
  say("Your browser is holding the sound back. Check that this tab isn't muted, then press Play again.");
} });
let bypass = false, riff = "lead", playing = null, now = null, timer = null; // playing: the key of the version asked for; now: the last one that came
const loads = {};
player.level("main", 1);
const cabinet = self.Cabinets.mount({ el: $("cabinet"), kind: null, pool, player, versions: () => (now ? [["main", now]] : []), say });
function say(t) { $("msg").textContent = t; }
async function loadRiff(name, as) { // stored in the workers as `as`: the riff at this pickup level
  const f = await fetch(`audio/${name}.wav`);
  if (!f.ok) throw Error(f.status);
  const d = new DataView(await f.arrayBuffer()), x = new Float32Array((d.byteLength - 44) / 2);
  let top = 0;
  for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i] = d.getInt16(44 + i * 2, true) / 32768));
  for (let i = 0; i < x.length; i++) x[i] *= design.input_volts / top;
  pool.riff(as, x);
}
const riffKey = () => `${riff}@${design.input_volts}`;
function heard() { // the circuit as it's played: out at Out, or at the probe we're listening at
  const at = listenAt !== null ? model.readings[listenAt]?.node : null, output = at && at !== "gnd" ? at : null;
  if (hearGood && model.good) return { doc: model.good, settings: {}, output, key: JSON.stringify([model.good.parts, output]) };
  const { doc, settings, idle, key } = model.pending && model.turned?.key === model.pending ? { ...model.turned, idle: null } : model;
  return doc && { doc, settings, idle, output, key: `${key}|${output}` };
}
const wanted = () => (bypass ? `${riffKey()}|dry` : model.doc ? `${riffKey()}|${heard().key}` : null);
/* Whether a circuit has an oscillator of its own. The riff is rendered in slices side by side, which only join up if the
   circuit settles, so one that never does has to be told apart (see restless in circuit.js). A knob can start or stop an
   oscillator, but it's asked only once for each set of parts, with the knobs as they are then. */
const restless = new Map();
async function neverSettles({ doc, settings }) {
  const pots = Object.entries(doc.parts).filter(([, p]) => p.kind === "pot").map(([pid]) => pid);
  const key = hash(JSON.stringify([doc.parts, doc.output, Object.entries(settings).filter(([k]) => !pots.includes(k))]));
  if (!restless.has(key)) restless.set(key, (await askSolver(doc, { settings, restless: true })).restless ?? false);
  return restless.get(key);
}
function sound(wait = 200) { // after any change: render the new version soon, if it's playing
  if (!player.on) return;
  clearTimeout(timer);
  timer = setTimeout(pump, wait);
  if (!bypass && !model.doc && !model.pending) say("The circuit can't play until the problems under Check are fixed.");
}
async function pump() {
  const want = wanted(), what = bypass ? null : heard(), current = () => player.on && playing === want;
  if (!player.on || !want || want === playing) return;
  playing = want;
  const r = riffKey();
  try { await (loads[r] ??= loadRiff(riff, r)); } catch {
    delete loads[r];
    if (!current()) return;
    stop(); drawPlayer();
    return say("The riff couldn't load. Check your connection, then press Play to try again.");
  }
  const slow = setTimeout(() => { if (current()) say("Updating the sound…"); }, 400);
  try {
    const wall = what && Object.values(what.doc.parts).some((p) => p.kind === "mains");
    const swings = what && (await neverSettles(what));
    if (current()) {
      if (what) pool.doc(what.doc);
      const v = await pool.render({ track: "main", riff: r, was: now, player, onEarly: () => { clearTimeout(slow); say(""); },
        ...(what ? { settings: what.settings, idle: what.idle, output: what.output, freeRunning: swings, whole: swings && !wall } : { bypass: true }) });
      if (v && current()) { now = v; player.set("main", v); say(""); }
    }
  } catch { if (current()) say("The solver couldn't play this circuit. Check the wiring under Check."); }
  clearTimeout(slow);
}
function stop() { player.stop(); pool.cancel("main"); playing = null; say(""); }
async function play() {
  if (player.on) { stop(); return drawPlayer(); }
  if (!bypass && !model.doc && !model.pending) return say("Fix the problems under Check first, then press Play.");
  say(!bypass && !model.doc ? "Switching the amp on…" : "Loading the riff…");
  const started = player.play();
  drawPlayer(); pump();
  try { await started; } catch { stop(); drawPlayer(); say("This browser can't play sound here. Try a newer one."); }
}
function newRiff() { player.drop(); pool.cancel("main"); now = playing = null; } // another recording, or hotter pickups
function drawPlayer() {
  if (design) cabinet.kind(self.Cabinets.kindOf(design.parts)); // an amp starts on another speaker cabinet than a pedal does
  $("play").textContent = player.on ? "Stop" : "Play";
  const r = listenAt !== null ? model.readings?.[listenAt] : null;
  $("listening").innerHTML = r ? `Listening at probe <b>${r.letter}</b>, not Out. <button class="link" data-listen="out">Back to Out</button>` : "";
  for (const b of document.querySelectorAll("[data-riff]")) b.setAttribute("aria-pressed", b.dataset.riff === riff);
  $("bypass").setAttribute("aria-pressed", bypass);
}

// ---------- tools and the pointer ----------
function setTool(t) {
  tool = t; wiring = null; ghost = null; turns = 0;
  for (const b of document.querySelectorAll("[data-tool]")) b.setAttribute("aria-pressed", b.dataset.tool === t);
  if (design) { draw(); readout(); }
}
function ghostAt(raw) {
  ghost = null;
  if (!raw) return;
  if (KINDS[tool]) {
    const at = snap(raw);
    let g = place(tool, at);
    for (let i = 0; i < turns; i++) if (g.from) g = turn(g);
    ghost = { id: "__new", part: KINDS[tool].make(), g: { ...g, short: "" } };
  } else if (tool === "probe") {
    const p = snapWire(raw), on = connects(p);
    ghost = { mark: `<circle cx="${p[0]}" cy="${p[1]}" r="6" fill="${on ? RED : "none"}" stroke="${RED}" stroke-width="2"/>` };
  } else if (tool === "ground" || tool === "label" || tool === "out") {
    const [x, y] = snapWire(raw);
    ghost = { mark: tool === "ground" ? D.ln(`M${x} ${y}v6M${x - 14} ${y + 6}h28M${x - 9} ${y + 12}h18M${x - 4} ${y + 18}h8`, Y) : `<circle cx="${x}" cy="${y}" r="3" fill="${Y}"/>` + D.tx(x + 7, y + 5, esc(tool === "out" ? "Out" : labelText), Y, "start", 13) };
  }
}
function hitAt(e) {
  const t = e.target.closest?.("[data-id],[data-wire],[data-label],[data-ground]");
  if (!t) return null;
  if (t.dataset.id) return { type: "part", id: t.dataset.id };
  if (t.dataset.wire) return { type: "wire", i: +t.dataset.wire };
  if (t.dataset.label) return { type: "label", i: +t.dataset.label };
  return { type: "ground", i: +t.dataset.ground };
}
sheet.addEventListener("pointerdown", (e) => {
  if (e.button && e.button !== 0) return;
  const raw = where(e);
  pointer = raw;
  if (bench && tool !== "probe") { const hit = hitAt(e); selected = hit?.type === "part" ? hit : null; return refresh(); }
  if (tool === "wire") { e.preventDefault(); return wireClick(raw); }
  if (tool === "probe") { e.preventDefault(); return probeClick(raw); }
  if (KINDS[tool]) {
    ghostAt(raw);
    const id = freshId(KINDS[tool].prefix), g = { ...ghost.g, short: id };
    change(() => { design.parts[id] = KINDS[tool].make(); design.drawing.parts[id] = g; selected = { type: "part", id }; });
    if (!e.shiftKey) setTool("select");
    return;
  }
  if (tool === "ground") { const p = snapWire(raw); change(() => { design.drawing.grounds.push(p); selected = { type: "ground", i: design.drawing.grounds.length - 1 }; }); if (!e.shiftKey) setTool("select"); return; }
  if (tool === "label" || tool === "out") {
    const p = snapWire(raw), text = tool === "out" ? "Out" : labelText;
    change(() => { design.drawing.labels.push([p[0], p[1], text, "start"]); selected = { type: "label", i: design.drawing.labels.length - 1 }; });
    if (!e.shiftKey) setTool("select");
    if (text !== "Out") $("labeltext")?.select();
    return;
  }
  // select, and maybe start dragging
  const hit = hitAt(e);
  selected = hit;
  if (hit && hit.type !== "wire") {
    const start = snap(raw), before = JSON.stringify(design);
    const from = hit.type === "part" ? pinList().filter((q) => q.pid === hit.id).map((q) => q.p) : [hit.type === "label" ? design.drawing.labels[hit.i] : design.drawing.grounds[hit.i]].map(([x, y]) => [x, y]);
    drag = { hit, start, before, from, geo: hit.type === "part" ? JSON.parse(JSON.stringify(design.drawing.parts[hit.id])) : null, wires: JSON.parse(JSON.stringify(design.drawing.wires)), labels: JSON.parse(JSON.stringify(design.drawing.labels)), grounds: JSON.parse(JSON.stringify(design.drawing.grounds)), moved: false };
    sheet.setPointerCapture(e.pointerId);
  }
  refresh();
});
sheet.addEventListener("pointermove", (e) => {
  pointer = where(e);
  if (drag) {
    const [x, y] = snap(pointer), dx = x - drag.start[0], dy = y - drag.start[1], d = design.drawing;
    if (!dx && !dy && !drag.moved) return;
    drag.moved = true;
    d.wires = JSON.parse(JSON.stringify(drag.wires)); d.labels = JSON.parse(JSON.stringify(drag.labels)); d.grounds = JSON.parse(JSON.stringify(drag.grounds));
    if (drag.hit.type === "part") d.parts[drag.hit.id] = shift(drag.geo, dx, dy);
    moveWiresWith(new Map(drag.from.map((p) => [key(p), [p[0] + dx, p[1] + dy]])));
    if (drag.hit.type === "label") { const l = d.labels[drag.hit.i]; l[0] = drag.from[0][0] + dx; l[1] = drag.from[0][1] + dy; }
    if (drag.hit.type === "ground") d.grounds[drag.hit.i] = [drag.from[0][0] + dx, drag.from[0][1] + dy];
    analyse(); draw();
    return;
  }
  if (tool !== "select") { ghostAt(pointer); draw(); }
});
function endDrag() {
  if (!drag) return;
  const was = drag; drag = null;
  if (was.moved) { undos.push(was.before); redos = []; dirty = true; keepDraft(); }
  refresh();
}
sheet.addEventListener("pointerup", endDrag);
sheet.addEventListener("pointercancel", endDrag);
sheet.addEventListener("pointerleave", () => { if (!drag) { pointer = null; ghost = null; draw(); } });
sheet.addEventListener("dblclick", () => { if (wiring) finishWire(); });
function wireClick(raw) {
  const p = snapWire(raw);
  if (!wiring) { wiring = [p]; return draw(); }
  if (same(p, wiring.at(-1))) return finishWire();
  wiring.push(...route(wiring.at(-1), p));
  if (connects(p)) finishWire(); else draw();
}
function finishWire() {
  const w = wiring && tidy(wiring.flat());
  wiring = null;
  if (w) change(() => { design.drawing.wires.push(w); selected = null; });
  else draw();
}
function remove() {
  if (!selected) return;
  const s = selected;
  change(() => {
    const d = design.drawing;
    if (s.type === "part") { delete design.parts[s.id]; delete d.parts[s.id]; }
    if (s.type === "wire") d.wires.splice(s.i, 1);
    if (s.type === "label") d.labels.splice(s.i, 1);
    if (s.type === "ground") d.grounds.splice(s.i, 1);
    selected = null;
  });
}
function rotate() {
  if (KINDS[tool]) { turns = (turns + 1) % 4; ghostAt(pointer); return draw(); }
  if (selected?.type !== "part") return;
  const id = selected.id, g = design.drawing.parts[id];
  if (!g.from) return;
  change(() => {
    const was = pinList().filter((q) => q.pid === id);
    design.drawing.parts[id] = turn(g);
    const now = X.pinPoints(model.parts[id], design.drawing.parts[id]);
    moveWiresWith(new Map(was.map((q) => [key(q.p), now[q.pin]]).filter(([, n]) => n)));
  });
}
function nudge(dx, dy) {
  if (selected?.type !== "part") return;
  const id = selected.id, was = pinList().filter((q) => q.pid === id).map((q) => q.p);
  change(() => { design.drawing.parts[id] = shift(design.drawing.parts[id], dx, dy); moveWiresWith(new Map(was.map((p) => [key(p), [p[0] + dx, p[1] + dy]]))); });
}

// ---------- events ----------
document.addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.tool) setTool(t.dataset.tool === tool && tool !== "select" ? "select" : t.dataset.tool);
  else if (t.id === "rotate" || t.dataset.act === "rotate") rotate();
  else if (t.id === "delete" || t.dataset.act === "delete") remove();
  else if (t.id === "undo") undo();
  else if (t.id === "redo") redo();
  else if (t.dataset.act === "flip") { const g = design.drawing.parts[selected.id]; change(() => { g.flip = !g.flip; }); }
  else if (t.dataset.step) {
    const p = design.parts[selected.id], list = p.kind === "capacitor" ? cat.capacitor[P.capacitorType(p)].values : cat[p.kind].values;
    const i = list.findIndex((v) => P.same(v, p.value)), next = list[Math.max(0, Math.min(list.length - 1, i + +t.dataset.step))];
    if (!P.same(next, p.value)) change(() => { p.value = next; });
  }
  else if (t.dataset.problem) { const at = model.problems[+t.dataset.problem].at; flash(at); }
  else if (t.dataset.unprobe) { const i = +t.dataset.unprobe; probes.splice(i, 1); listenAt = listenAt === i ? null : listenAt > i ? listenAt - 1 : listenAt; refresh(); }
  else if (t.dataset.listen) { const i = t.dataset.listen === "out" ? null : +t.dataset.listen; listenAt = listenAt === i ? null : i; refresh(); drawPlayer(); if (!player.on) play(); }
  else if (t.dataset.mode) { meterMode = t.dataset.mode; leads = []; if (tool !== "probe") setTool("probe"); refresh(); }
  else if (t.dataset.swap) { leads = [leads[1], leads[0]]; refresh(); }
  else if (t.dataset.clearleads) { leads = []; refresh(); }
  else if (t.dataset.nexttask) { Object.assign(bench, { index: bench.index + 1, done: false, reading: null }); refresh(); }
  else if (t.dataset.replace) replace(t.dataset.replace);
  else if (t.dataset.hint) { bench.hint = true; refresh(); }
  else if (t.dataset.next) { Object.assign(bench, { index: bench.index + 1, tries: 0, fixed: false, hint: false, verdict: null }); hearGood = false; refresh(); }
  else if (t.dataset.good) { hearGood = !hearGood; refresh(); if (!player.on) play(); }
  else if (t.id === "play") play();
  else if (t.dataset.riff) { riff = t.dataset.riff; newRiff(); drawPlayer(); pump(); }
  else if (t.id === "bypass") { bypass = !bypass; playing = null; drawPlayer(); pump(); }
  else if (t.id === "csv") downloadCsv();
  else if (t.id === "new") { if (!dirty || confirm("Start a new design? Your current one isn't saved.")) load(blank()); }
  else if (t.id === "open") openDialog();
  else if (t.id === "save") save();
  else if (t.id === "download") downloadDesign();
  else if (t.id === "openfile") $("file").click();
  else if (t.dataset.lesson) openLesson(t.dataset.lesson);
  else if (t.dataset.design) openSaved(t.dataset.design);
  else if (t.dataset.forget) forget(t.dataset.forget, t.dataset.name);
  else if (t.dataset.signin) { keepDraft(); A.signIn(); }
});
function flash(at) {
  const [x, y] = at, c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", 24); c.setAttribute("fill", "none"); c.setAttribute("stroke", RED); c.setAttribute("stroke-width", 4); c.classList.add("flash");
  sheet.appendChild(c);
  sheet.scrollIntoView({ behavior: "smooth", block: "nearest" });
  setTimeout(() => c.remove(), 1600);
}
document.addEventListener("change", (e) => {
  const f = e.target.dataset.field;
  if (e.target.id === "file") return openFile(e.target.files[0]);
  if (e.target.id === "level") { change(() => { design.input_volts = +e.target.value; }); newRiff(); return; }
  if (e.target.id === "name") { change(() => { design.name = e.target.value.trim().slice(0, 100) || "My pedal"; }); return; }
  if (e.target.dataset.knob && bench) return refresh();
  if (e.target.dataset.knob) { undos.push(JSON.stringify({ ...design, parts: { ...design.parts, [e.target.dataset.knob]: { ...design.parts[e.target.dataset.knob], position: knobWas } } })); dirty = true; keepDraft(); refresh(); return; }
  if (!f || !selected) return;
  const v = e.target.value;
  if (selected.type === "label") {
    const l = design.drawing.labels[selected.i];
    if (f === "label") { const t = v.trim().slice(0, 40); if (t) { labelText = t === "Out" ? labelText : t; change(() => { l[2] = t; }); } else inspector(); }
    if (f === "anchor") change(() => { l[3] = v; });
    return;
  }
  const p = design.parts[selected.id], g = design.drawing.parts[selected.id];
  change(() => {
    if (f === "value") { if (p.kind === "capacitor") p.type = P.capacitorType(p); p.value = +v; }
    if (f === "type") { p.type = v; p.value = P.nearest(cat.capacitor[v].values, p.value); }
    if (f === "taper") p.taper = v;
    if (f === "freq") p.freq = +v;
    if (f === "part" && p.kind === "transformer") { Object.assign(p, transformer(v), { name: p.name }); Object.assign(g, transformerPlace(p)); }
    else if (f === "part") p.part = v, delete p.model;
    if (f === "short") g.short = v.slice(0, 24);
    if (f === "power") g.power = v.trim() || "+9 V";
    if (f === "unit") { if (+v === 2) g.unit = 2; else delete g.unit; }
  });
});
let knobWas = null;
document.addEventListener("pointerdown", (e) => { if (e.target.dataset?.knob) knobWas = design.parts[e.target.dataset.knob].position; });
document.addEventListener("focusin", (e) => { if (e.target.dataset?.knob) knobWas = design.parts[e.target.dataset.knob].position; });
document.addEventListener("input", (e) => {
  const pid = e.target.dataset.knob;
  if (!pid) return;
  const p = design.parts[pid], at = (e.target.value / 100).toFixed(1);
  p.position = e.target.value / 1000;
  $("ko-" + pid).textContent = at; e.target.setAttribute("aria-valuetext", `${at} of 10`);
  analyse(); sound(0); draw(); curve(); readout();
  if (deepOnes().length) self.Deeper.update($("repair"), deepOnes(), deepFill());
});
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input,select,textarea,dialog")) return;
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (bench) { // only the probe and looking on the repair bench
    if ((k === "p" || k === "m") && !mod) setTool("probe");
    if (k === "escape") { setTool("select"); selected = null; refresh(); }
    return;
  }
  if (mod && k === "z") { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && k === "y") { e.preventDefault(); return redo(); }
  if (mod) return;
  if (k === "escape") { if (wiring) { wiring = null; return draw(); } setTool("select"); selected = null; return refresh(); }
  if (k === "w") return setTool("wire");
  if (k === "p" || k === "m") return setTool("probe");
  if (k === "r") return rotate();
  if (k === "delete" || k === "backspace") { e.preventDefault(); return remove(); }
  const arrows = { arrowleft: [-GRID, 0], arrowright: [GRID, 0], arrowup: [0, -GRID], arrowdown: [0, GRID] };
  if (arrows[k] && selected?.type === "part") { e.preventDefault(); nudge(...arrows[k]); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) player.wake(); });

// ---------- files, the account, and the course ----------
const fileName = (s) => (s.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim() || "My pedal");
function download(name, type, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function downloadCsv() { download(`${fileName(design.name)} parts list.csv`, "text/csv", P.csv(model.bom)); }
function downloadDesign() { download(`${fileName(design.name)}.json`, "application/json", JSON.stringify({ ...design, drawing: { ...design.drawing } }, null, 1)); status("Downloaded. Open it again with Open…, then Choose a file."); }
async function openFile(file) {
  $("file").value = "";
  if (!file) return;
  if (file.size > 256 * 1024) return status("That file is too big to be a design.");
  try { load(clean(JSON.parse(await file.text())), null, `Opened ${file.name}.`); $("opener").close(); }
  catch (e) { status(e instanceof SyntaxError ? "That file isn't a design: it isn't JSON." : e.message); }
}
async function openLesson(id, quiet = false) {
  if (!quiet && dirty && !confirm("Open this circuit? Your current design isn't saved.")) return;
  let lesson;
  try {
    const r = await fetch(`lessons/${encodeURIComponent(id)}.json`);
    if (!r.ok) throw Error(r.status);
    lesson = await r.json();
  } catch { return status("That circuit couldn't load. Check your connection and try again."); }
  load(fromLesson(lesson), null, "Opened from the course. Change anything you like: the lesson stays as it was.");
  if ($("opener").open) $("opener").close();
}
async function openSaved(id) {
  if (dirty && !confirm("Open this design? Your current one isn't saved.")) return;
  status("Opening…");
  try {
    const { design: d } = await A.api(`/designs/${encodeURIComponent(id)}`, { waiting: () => status("Waking the database. This takes a few seconds after a quiet spell…") });
    load(clean(d.doc), d.id, `Opened ${d.name}.`);
    $("opener").open && $("opener").close();
  } catch (e) { status(e.message); }
}
async function forget(id, name) {
  if (!confirm(`Delete “${name}” from your account? This can't be undone.`)) return;
  try { await A.api(`/designs/${encodeURIComponent(id)}`, { method: "DELETE" }); if (savedId === id) { savedId = null; dirty = true; keepDraft(); refresh(); } listMine(); }
  catch (e) { status(e.message); }
}
async function listMine() {
  const el = $("mine"), c = await A.settings();
  if (!c) { el.innerHTML = `<p class="small">Saving to an account isn't set up on this copy of the site. Use Download file to keep a design.</p>`; return; }
  if (!A.signedIn()) { el.innerHTML = `<p class="small">Sign in to see the designs you've saved.</p><p><button data-signin="1">Sign in</button></p>`; return; }
  el.innerHTML = `<p class="small">Loading your designs…</p>`;
  try {
    const { designs } = await A.api("/designs", { waiting: () => { el.innerHTML = `<p class="small">Waking the database. This takes a few seconds after a quiet spell…</p>`; } });
    el.innerHTML = designs.length ? `<ul class="mine">${designs.map((d) => `<li><button data-design="${esc(d.id)}">${esc(d.name)}</button> <span class="small">${esc(new Date(d.updated_at).toLocaleDateString())}</span> <button class="link" data-forget="${esc(d.id)}" data-name="${esc(d.name)}">Delete</button></li>`).join("")}</ul>` : `<p class="small">Nothing saved yet.</p>`;
  } catch (e) { el.innerHTML = `<p class="small">${esc(e.message)}</p>`; }
}
function openDialog() {
  $("lessons").innerHTML = course.filter((l) => l.lesson && !l.silent).map((l) => `<button data-lesson="${esc(l.lesson)}"><b>${esc(l.title)}</b></button>`).join("");
  $("opener").showModal();
  listMine();
}
async function save() {
  const c = await A.settings();
  if (!c) return status("Saving to an account isn't set up on this copy of the site. Use Download file to keep your design.");
  if (!A.signedIn()) { keepDraft({ saveAfterSignIn: true }); status("Sign in to save. Your design will be here when you get back."); return A.signIn(); }
  status("Saving…");
  try {
    const body = { name: design.name, doc: design }, waiting = () => status("Waking the database. This takes a few seconds after a quiet spell…");
    if (savedId) await A.api(`/designs/${encodeURIComponent(savedId)}`, { method: "PUT", body, waiting });
    else savedId = (await A.api("/designs", { method: "POST", body, waiting })).design.id;
    dirty = false; keepDraft(); refresh(); status("Saved to your account.");
  } catch (e) {
    if (e instanceof A.SignedOut) { keepDraft({ saveAfterSignIn: true }); return status(e.message); }
    status(e.message);
  }
}

// ---------- start ----------
(async () => {
  try {
    const [c, plan] = await Promise.all([fetch("catalog.json").then((r) => r.json()), fetch("lessons/course.json").then((r) => r.json())]);
    cat = c; course = plan.lessons; // every stop on the map (the Open dialog lists the ones with circuits)
  } catch { status("The editor couldn't load. Check your connection and reload the page."); return; }
  const q = new URLSearchParams(location.search), draft = readDraft();
  setTool("select"); drawPlayer();
  const resume = draft?.saveAfterSignIn && A.signedIn(); // back from signing in to save: finish saving
  if (q.get("repair")) return openRepair(q.get("repair"));
  if (q.get("practice")) return openPractice(q.get("practice"));
  if (!resume && q.get("open")) return openLesson(q.get("open"), true);
  if (!resume && q.get("design") && A.signedIn()) return openSaved(q.get("design"));
  if (draft?.design) {
    try {
      load(clean(draft.design), draft.savedId || null);
      dirty = !!draft.dirty; keepDraft(); refresh();
      if (draft.saveAfterSignIn && A.signedIn()) save();
      return;
    } catch { /* a draft from an older editor: start fresh */ }
  }
  load(blank());
})();
}
