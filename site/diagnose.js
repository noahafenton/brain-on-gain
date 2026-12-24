/* Compares the voltages measured in a real amp or pedal with what its circuit should read, and works
   out which single fault would explain the difference. No page of its own: amps.js shows the results.

   Trying a hundred-odd faults on a wall-powered amp by switching each one on from cold would take
   minutes. Instead:
     - The supply (wall, power transformer, rectifier, reservoir capacitor) is simulated on its own with
       a few loads, which gives its voltage for any current drawn from it.
     - Everything after the reservoir is a DC problem, fed from that curve. Each takes milliseconds.
   tests/test_diagnose.py holds this shortcut to the full simulation (Circuit.operating), working and broken.

   No amp reads exactly what the simulator says: parts are 10% parts, tubes vary, transformers differ.
   So the same circuit is worked out many times with its parts varied that way. The spread gives each
   point its range, and how the points move together (a high supply lifts everything) decides how well a
   fault fits, so an amp that's a little high everywhere isn't mistaken for a broken one. */
(function (root) {
  const need = (name, file) => root[name] || (typeof require !== "undefined" ? require(file) : null);
  const C = need("Circuit", "./circuit.js"), F = need("Faults", "./faults.js"), X = need("Schematic", "./schematic.js");
  const GND = "gnd", TUBES = ["triode", "pentode"];
  const METER_OHMS = 10e6;                       // a digital meter's own resistance, across whatever it measures
  const LOADS = [1e6, 30e3, 12e3, 7e3, 4.5e3, 3e3, 1.8e3, 600]; // ohms: from nothing drawn to a near short
  const SPREAD = { resistor: 0.05, tube: 0.12, supply: 0.08, bias: 0.05, beta: 0.2 }; // one standard deviation, as a share (an old transformer can be well off the modern one simulated)
  const MODEL = { share: 0.04, volts: 0.1 };     // what the simulator itself, and your meter, may be off by
  const TRIALS = 80, WIDE = 2;                   // circuits tried for the range, and how many deviations wide it is
  const pinsOf = (p) => (Array.isArray(p.pins) ? p.pins : Object.values(p.pins));

  // ---------- resting voltages, the quick way ----------
  // Which parts make the supply, and the point it feeds. Null for a circuit run from a battery.
  function supplyOf(parts) {
    const ids = Object.keys(parts), wall = ids.find((id) => parts[id].kind === "mains");
    if (!wall) return null;
    const rect = ids.find((id) => parts[id].kind === "rectifier");
    if (!rect) throw Error("a wall-powered amp needs a rectifier tube");
    const at = parts[rect].pins.cathode, live = parts[wall].pins.find((n) => n !== GND);
    const pt = ids.find((id) => parts[id].kind === "transformer" && parts[id].pins.includes(live));
    const caps = ids.filter((id) => parts[id].kind === "capacitor" && pinsOf(parts[id]).includes(at) && pinsOf(parts[id]).includes(GND));
    return { wall, pt, rect, caps, at, ids: [wall, pt, rect, ...caps] };
  }
  // The supply's voltage at several currents: [[amps, volts], ...], least current first.
  function supplyCurve(parts, sup, volts, faults = []) {
    let own = Object.fromEntries(sup.ids.map((id) => [id, parts[id]]));
    own[sup.wall] = { ...own[sup.wall], value: volts };
    for (const f of faults) own = F.apply(own, f);
    if (!own[sup.rect]) return [[0, 0], [1, 0]]; // no rectifier, no supply
    return LOADS.map((ohms) => {
      const v = C.operating({ parts: { ...own, "load.": { kind: "resistor", value: ohms, pins: [sup.at, GND] } }, output: sup.at }, {})[sup.at];
      return [v / ohms, v];
    });
  }
  // Every point's voltage with the rest of the circuit fed from that curve. `scale` moves the whole curve.
  function rest(parts, sup, curve, scale = 1) {
    if (!sup) return check(C.operating({ parts, output: GND }, {}));
    const after = { ...parts };
    for (const id of [sup.wall, sup.pt, sup.rect]) delete after[id];
    let seg = Math.min(3, curve.length - 2), op;
    const seen = new Set();
    while (!seen.has(seg)) { // the curve is straight between two loads: find the stretch this circuit's current lands on
      seen.add(seg);
      const [i1, v1] = curve[seg], [i2, v2] = curve[seg + 1], ohms = Math.max((v1 - v2) / (i2 - i1), 0.01), open = v1 + i1 * ohms;
      after["supply.v"] = { kind: "source", value: open * scale, pins: ["supply.open", GND] };
      after["supply.r"] = { kind: "resistor", value: ohms, pins: ["supply.open", sup.at] };
      op = check(C.operating({ parts: after, output: GND }, {}));
      const amps = (op["supply.open"] - op[sup.at]) / ohms / scale;
      let next = 0;
      while (next < curve.length - 2 && amps > curve[next + 1][0]) next++;
      seg = next;
    }
    return op;
  }
  function check(op) {
    if (!Object.values(op).every(Number.isFinite)) throw Error("this circuit has no resting state");
    return op;
  }

  // ---------- where to put the red lead ----------
  const PIN_WORDS = { plate: "plate", cathode: "cathode", grid: "grid", screen: "screen", collector: "collector", base: "base", emitter: "emitter", plus: "+ input", minus: "− input", out: "output" };
  const ORDER = { plate: 0, screen: 1, cathode: 2, grid: 3, collector: 0, base: 1, emitter: 2, out: 0, plus: 1, minus: 2 };
  /* The points worth measuring: the supply's filter capacitors, then every tube, transistor and op amp pin.
     Each circuit point appears once, under the first of its names. `skip` leaves some out by name.
     Returns [{ id, node, group, name, pin, also, at }]: at is where it is on the drawing. */
  function points(doc, drawing, skip = []) {
    const parts = doc.parts, sup = supplyOf(parts), out = [], byNode = {};
    const place = (pid, pin) => { const g = drawing?.parts?.[pid]; return g ? X.pinPoints(parts[pid], g)[pin] || null : null; };
    const add = (node, group, name, pin, at) => {
      if (node === GND || skip.includes(node)) return;
      if (byNode[node]) { const twin = byNode[node]; twin.also.push(name === twin.name && pin ? pin : pin ? `${name} (${pin})` : name); return; }
      out.push(byNode[node] = { id: node, node, group, name, pin, also: [], at });
    };
    const source = Object.entries(parts).filter(([, p]) => p.kind === "battery" || p.kind === "source");
    for (const [pid, p] of source) add(p.pins[0], "Power supply", p.name, "", place(pid, 0));
    if (sup) {
      let k = 0;
      const filters = Object.entries(parts).filter(([, p]) => p.kind === "capacitor" && /electrolytic/.test(p.type || "") && p.pins.includes(GND) && /filter|reservoir/i.test(p.name));
      filters.sort((a, b) => b[1].pins.includes(sup.at) - a[1].pins.includes(sup.at));
      for (const [pid, p] of filters) { const i = p.pins[0] === GND ? 1 : 0; if (!byNode[p.pins[i]]) k++; add(p.pins[i], "Power supply", `B+${k}`, `${pid}, + end`, place(pid, i)); }
      add(sup.at, "Power supply", "Rectifier output", sup.rect, place(sup.rect, "cathode"));
    }
    for (const [pid, p] of Object.entries(parts)) {
      if (![...TUBES, "transistor", "opamp"].includes(p.kind)) continue;
      const pins = Object.keys(p.pins).filter((k) => k in ORDER).sort((a, b) => ORDER[a] - ORDER[b]);
      for (const k of pins) add(p.pins[k], `${pid}: ${p.name}`, `${pid} ${PIN_WORDS[k]}`, legs(p, k, drawing?.parts?.[pid]?.unit), place(pid, k));
    }
    return out;
  }
  // The real part's pin for this lead. A twin tube's halves are interchangeable, and amps differ in which
  // they use where, so unless the drawing says which half it is, this gives both.
  function legs(p, pin, unit) {
    const n = p.pinout?.pins?.[pin];
    if (n == null) return "";
    if (!Array.isArray(n)) return `pin ${n}`;
    if (p.pinout.channels === 2) return unit ? `pin ${n[unit - 1]}` : `pin ${n.join(" or ")}`;
    return `pin ${n.join(" or ")}`;
  }

  // ---------- what a working one reads, and how far that can move ----------
  function random(seed) { // the same "random" numbers every time, so a range doesn't change between visits
    return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function vary(parts, draw) { // one amp off the line: every part a little out
    const out = {}, by = (sd) => Math.exp(sd * Math.max(-2.5, Math.min(2.5, draw())));
    for (const [id, p] of Object.entries(parts)) {
      if ((p.kind === "resistor" || p.kind === "pot") && !p.stand_in) out[id] = { ...p, value: p.value * by(SPREAD.resistor) };
      else if (TUBES.includes(p.kind)) { const k = by(SPREAD.tube), m = p.model; out[id] = { ...p, model: { ...m, kg1: m.kg1 / k, ...(m.kg2 ? { kg2: m.kg2 / k } : {}) } }; }
      else if (p.kind === "transistor") out[id] = { ...p, model: { ...p.model, bf: p.model.bf * by(SPREAD.beta) } };
      else if (p.kind === "source" || p.kind === "battery") out[id] = { ...p, value: p.value * by(SPREAD.bias) };
      else out[id] = p;
    }
    return out;
  }
  /* Everything needed to judge readings from one circuit: { points: [{..., volts, low, high, sd}], ... }.
     opts.wall: the wall voltage measured (or the battery's), if known. */
  function prepare(doc, pts, opts = {}) {
    const sup = supplyOf(doc.parts), parts = { ...doc.parts };
    const main = sup ? sup.wall : Object.keys(parts).find((id) => parts[id].kind === "battery");
    const nominal = main ? parts[main].value : 0, wall = opts.wall || nominal, ratio = nominal ? wall / nominal : 1;
    for (const [id, p] of Object.entries(parts)) if (p.kind === "source" || p.kind === "battery") parts[id] = { ...p, value: p.value * ratio }; // the bias and reference follow the supply
    const curve = sup && supplyCurve(parts, sup, wall), nodes = pts.map((p) => p.node);
    const op = rest(parts, sup, curve), raw = nodes.map((n) => op[n]);
    // your meter draws a little current of its own, which pulls down points fed through big resistors
    const pull = nodes.map((n, i) => {
      if (Math.abs(raw[i]) < 0.05) return 1;
      const v = rest({ ...parts, "meter.": { kind: "resistor", value: METER_OHMS, pins: [n, GND] } }, sup, curve)[n];
      return v / raw[i];
    });
    const volts = raw.map((v, i) => v * pull[i]);
    const uniform = random(1957), normal = () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
    const trials = [];
    for (let t = 0; t < TRIALS; t++) {
      try { const o = rest(vary(parts, normal), sup, curve, Math.exp(SPREAD.supply * Math.max(-2.5, Math.min(2.5, normal())))); trials.push(nodes.map((n, i) => o[n] * pull[i])); } catch { /* an unlucky mix with no resting state */ }
    }
    const cov = nodes.map((_, i) => nodes.map((_, j) => trials.reduce((s, x) => s + (x[i] - volts[i]) * (x[j] - volts[j]), 0) / trials.length));
    const ready = { doc: { ...doc, parts }, sup, curve, wall, nominal, nodes, pull, volts, cov };
    ready.points = pts.map((p, i) => { const sd = Math.sqrt(cov[i][i] + own(volts[i]) ** 2); return { ...p, volts: volts[i], sd, low: volts[i] - WIDE * sd, high: volts[i] + WIDE * sd, loaded: pull[i] < 0.97 }; });
    return ready;
  }
  const own = (v) => MODEL.share * Math.abs(v) + MODEL.volts;

  // ---------- the faults worth considering ----------
  // A fault that comes in degrees (a drift, a leak, wear) is listed mildest first; judge() fills in between them.
  // `rare`: how much less often it happens than a worn tube or a leaky capacitor, as a handicap in the score.
  function suspects(doc) {
    const out = [], parts = doc.parts, sup = supplyOf(parts), add = (part, fault, rare, more = {}) => out.push({ part, fault, rare, ...more });
    if (sup) out.push({ part: sup.wall, fault: "off", rare: 0 });
    for (const [id, p] of Object.entries(parts)) {
      if (p.stand_in || p.kind === "input" || p.kind === "mains") continue;
      if (p.kind === "resistor") { for (const x of [1.3, 1.7, 2.3, 3.5, 6, 12]) add(id, "value", 1, { value: p.value * x }); add(id, "open", 1.5); }
      else if (p.kind === "capacitor") {
        if (sup?.caps.includes(id)) { add(id, "open", 0.5); add(id, "short", 1); continue; }
        for (const ohms of [30e6, 12e6, 5e6, 2.2e6, 1e6, 400e3, 150e3, 40e3, 5e3]) add(id, "leaky", 0.5, { value: ohms });
        add(id, "short", 1);
      } else if (TUBES.includes(p.kind)) { for (const x of [0.7, 0.5, 0.35, 0.2, 0.08]) add(id, "weak", 0, { value: x }); add(id, "open", 0); }
      else if (p.kind === "rectifier") add(id, "open", 0);
      else if (p.kind === "transistor") { add(id, "open", 0.5); add(id, "short", 0.5); }
      else if (p.kind === "opamp" || p.kind === "diode") { add(id, "open", 1); if (p.kind === "diode") add(id, "short", 1); }
      else if (p.kind === "pot") add(id, "open", 2);
      else if (p.kind === "battery") for (const x of [0.8, 0.6, 0.3]) add(id, "low", 0, { value: p.value * x });
      else if (p.kind === "source") for (const x of [0.7, 0.4, 0]) add(id, "low", 0.5, { value: p.value * x });
      else if (p.kind === "transformer") for (const w of p.windings || Object.keys(p.model.windings)) if (w !== "speaker") add(id, "open", id === sup?.pt ? 1.5 : 1, { winding: w });
    }
    return out;
  }
  // What every measuring point would read with this fault, or null if it can't be worked out.
  function predict(ready, fault) {
    const { doc, sup, curve, nodes, pull, wall } = ready;
    try {
      if (fault.fault === "off") return nodes.map(() => 0);
      let c = curve, parts = doc.parts;
      if (sup && (fault.part === sup.pt || fault.part === sup.rect || (sup.caps.includes(fault.part) && fault.fault === "open"))) c = supplyCurve(parts, sup, wall, [fault]);
      if (!(sup && (fault.part === sup.pt || fault.part === sup.rect))) parts = F.apply(parts, fault);
      const op = rest(parts, sup, c);
      return nodes.map((n, i) => (op[n] ?? 0) * pull[i]);
    } catch { return null; }
  }
  // Try them all. Slow (a second or two), so do it once per circuit and wall voltage. `each` hears how far along it is.
  function tryAll(ready, each = () => {}) {
    const list = suspects(ready.doc), out = [];
    list.forEach((f, k) => { const volts = predict(ready, f); if (volts) out.push({ ...f, volts }); each((k + 1) / list.length); });
    return out;
  }

  // ---------- judging the readings ----------
  function solve(A, b) { // a small symmetric system, by elimination
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let k = 0; k < n; k++) {
      let p = k; for (let r = k + 1; r < n; r++) if (Math.abs(M[r][k]) > Math.abs(M[p][k])) p = r;
      [M[k], M[p]] = [M[p], M[k]];
      for (let r = k + 1; r < n; r++) { const f = M[r][k] / M[k][k]; for (let c = k; c <= n; c++) M[r][c] -= f * M[k][c]; }
    }
    const x = Array(n);
    for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c]; x[r] = s / M[r][r]; }
    return x;
  }
  // How far point i can be from `volts` if that's what the circuit should read: its healthy spread, sized to the voltage it has now.
  const share = (ready, volts, i) => { const v = Math.abs(ready.volts[i]); return v < 0.05 ? 1 : Math.max(0, Math.min(3, Math.abs(volts[i]) / v)); };
  function misfit(ready, volts, idx, read) { // squared distance, in deviations, allowing for points that move together
    const k = idx.map((i) => share(ready, volts, i)), r = idx.map((i, a) => read[a] - volts[i]);
    const A = idx.map((i, a) => idx.map((j, b) => ready.cov[i][j] * k[a] * k[b] + (i === j ? own(volts[i]) ** 2 : 0)));
    return solve(A, r).reduce((s, x, a) => s + x * r[a], 0);
  }
  const STEPS = [0.25, 0.5, 0.75, 1];
  /* Between two degrees of the same fault, a and b: a share t of the way, in value (by ratio) and in voltage.
     The degrees are close enough together for a straight line. */
  function between(a, b, t) {
    if (t === 1) return b;
    const value = a.value * b.value > 0 ? a.value * Math.pow(b.value / a.value, t) : a.value + (b.value - a.value) * t;
    return { ...b, value, volts: b.volts.map((v, i) => a.volts[i] + (v - a.volts[i]) * t) };
  }
  const sdAt = (ready, volts, i) => Math.sqrt(ready.cov[i][i] * share(ready, volts, i) ** 2 + own(volts[i]) ** 2);
  const CLOSE = 5;      // a fault this near the best one can't be told from it
  /* readings: { point id: volts }. tried: tryAll's answer. Returns
       verdict   "none" (nothing entered), "good", "near" (a point just outside its range, which parts' tolerances
                 can still explain), "fault", or "unclear" (off, but no single fault explains it)
       points    { id: "ok" | "high" | "low" }
       faults    the best explanations, one per part: { part, fault, value, volts, fits, of, score }
       next      the unmeasured point that would best tell them apart, if any: { id, reads: [[part, volts]] } */
  function judge(ready, tried, readings) {
    const idx = [], read = [];
    ready.points.forEach((p, i) => { if (Number.isFinite(readings[p.id])) { idx.push(i); read.push(readings[p.id]); } });
    const marks = {};
    idx.forEach((i, a) => { const p = ready.points[i]; marks[p.id] = read[a] < p.low ? "low" : read[a] > p.high ? "high" : "ok"; });
    if (!idx.length) return { verdict: "none", points: marks, faults: [], next: null };
    const healthy = misfit(ready, ready.volts, idx, read), limit = idx.length + 3 * Math.sqrt(2 * idx.length);
    const off = Object.values(marks).some((m) => m !== "ok");
    const far = idx.some((i, a) => Math.abs(read[a] - ready.volts[i]) > 3 * ready.points[i].sd);
    if (!far && healthy <= limit) return { verdict: off ? "near" : "good", points: marks, faults: [], next: null };
    const best = new Map(); // each part's best fit
    tried.forEach((b, k) => {
      const a = tried[k - 1], same = a && a.part === b.part && a.fault === b.fault && a.value !== undefined;
      for (const f of same ? STEPS.map((t) => between(a, b, t)) : [b]) {
        const score = misfit(ready, f.volts, idx, read) + 2 * f.rare, had = best.get(f.part);
        if (!had || score < had.score) best.set(f.part, { ...f, score, fits: idx.filter((i, n) => Math.abs(read[n] - f.volts[i]) <= WIDE * sdAt(ready, f.volts, i)).length, of: idx.length });
      }
    });
    const ranked = [...best.values()].sort((a, b) => a.score - b.score), top = ranked[0];
    // "explains it" means it fits about as well as a working amp would fit its own chart, and far better than "nothing's wrong"
    if (!top || top.score > limit + 2 * top.rare || healthy - top.score < 4) return { verdict: "unclear", points: marks, faults: ranked.slice(0, 3).filter((f) => healthy - f.score >= 4), next: null };
    const faults = ranked.filter((f) => f.score - top.score <= CLOSE && f.score <= limit + 2 * f.rare).slice(0, 5);
    return { verdict: "fault", points: marks, faults, next: next(ready, faults, idx) };
  }
  function next(ready, faults, measured) {
    if (faults.length < 2) return null;
    let best = null;
    ready.points.forEach((p, i) => {
      if (measured.includes(i)) return;
      let apart = 0; // how many pairs this point separates, and by how much
      for (let a = 0; a < faults.length; a++) for (let b = a + 1; b < faults.length; b++) {
        const x = faults[a].volts, y = faults[b].volts;
        apart += Math.min(6, Math.abs(x[i] - y[i]) / Math.hypot(sdAt(ready, x, i), sdAt(ready, y, i)));
      }
      if (!best || apart > best.apart) best = { apart, i };
    });
    if (!best || best.apart < 2) return null;
    return { id: ready.points[best.i].id, reads: faults.map((f) => [f.part, f.volts[best.i]]) };
  }

  const api = { points, prepare, suspects, predict, tryAll, judge, supplyOf, supplyCurve, rest, vary, random, WIDE };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Diagnose = api;
})(typeof self !== "undefined" ? self : this);
