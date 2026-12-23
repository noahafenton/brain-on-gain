/* What lesson files can say about a circuit. A lesson writes formulas like
     1 / (2*pi*sqrt(PUL * CT))          a textbook answer, from part values
     peak()                             what the simulated circuit actually does
   and text like "the cut starts around {corner()|hz}".
   The page and the tests both use this, so every number a lesson states is checked.
   Runs on the page and in Node. */
(function (root) {
  const C = root.Circuit || (typeof require !== "undefined" ? require("./circuit.js") : null);

  // ---- a small, safe formula language: numbers, part names, + - * / ^, functions, "strings" ----
  function parse(text) {
    const tokens = [], re = /\s*(?:(\d+\.?\d*(?:e[-+]?\d+)?|\.\d+(?:e[-+]?\d+)?)|([A-Za-z_][A-Za-z0-9_.]*)|"([^"]*)"|(\S))/gy;
    let m;
    while (re.lastIndex < text.length && (m = re.exec(text))) {
      if (m[1] != null) tokens.push({ num: parseFloat(m[1]) });
      else if (m[2] != null) tokens.push({ name: m[2] });
      else if (m[3] != null) tokens.push({ str: m[3] });
      else if (m[4] != null) tokens.push({ op: m[4] });
    }
    let i = 0;
    const peek = () => tokens[i], take = (op) => { if (tokens[i]?.op !== op) throw Error(`expected "${op}" in ${text}`); i++; };
    function sum() { let a = product(); while (peek()?.op === "+" || peek()?.op === "-") { const op = tokens[i++].op, b = product(); a = { op, a, b }; } return a; }
    function product() { let a = power(); while (peek()?.op === "*" || peek()?.op === "/") { const op = tokens[i++].op, b = power(); a = { op, a, b }; } return a; }
    function power() { const a = unary(); if (peek()?.op === "^") { i++; return { op: "^", a, b: power() }; } return a; }
    function unary() { if (peek()?.op === "-") { i++; return { op: "neg", a: unary() }; } return atom(); }
    function atom() {
      const t = tokens[i++];
      if (!t) throw Error(`formula ends too soon: ${text}`);
      if (t.num != null) return { num: t.num };
      if (t.str != null) return { str: t.str };
      if (t.op === "(") { const e = sum(); take(")"); return e; }
      if (t.name) {
        if (peek()?.op === "(") {
          i++;
          const args = [];
          if (peek()?.op !== ")") { args.push(sum()); while (peek()?.op === ",") { i++; args.push(sum()); } }
          take(")");
          return { call: t.name, args };
        }
        return { name: t.name };
      }
      throw Error(`can't read "${t.op}" in ${text}`);
    }
    const tree = sum();
    if (i < tokens.length) throw Error(`unexpected "${tokens[i].op ?? tokens[i].name}" in ${text}`);
    return tree;
  }
  function evaluate(tree, env) {
    if (tree.num != null) return tree.num;
    if (tree.str != null) return tree.str;
    if (tree.name) { if (!(tree.name in env.vars)) throw Error(`unknown name ${tree.name}`); return env.vars[tree.name]; }
    if (tree.call) { const f = env.funcs[tree.call]; if (!f) throw Error(`unknown function ${tree.call}()`); return f(...tree.args.map((a) => evaluate(a, env))); }
    const a = evaluate(tree.a, env);
    if (tree.op === "neg") return -a;
    const b = evaluate(tree.b, env);
    return { "+": a + b, "-": a - b, "*": a * b, "/": a / b, "^": Math.pow(a, b) }[tree.op];
  }

  // ---- a steady tone through the circuit: the wave that comes out, and its harmonics ----
  const TONE_RATE = 192000;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  // tones: the notes going in, in whole Hz, each with a peak of `volts`. Returns the strength of every
  // whole-number multiple of their common base pitch (amps[k] at k × base, in volts), the wave's
  // highest and lowest points, and two cycles of the wave to draw.
  function spectrum(doc, settings, tones, volts) {
    const base = tones.reduce(gcd), P = TONE_RATE / base;
    if (!Number.isInteger(P)) throw Error(`tones must divide ${TONE_RATE} Hz evenly`);
    const settle = 4, keep = 4, N = (settle + keep) * P, x = new Float64Array(N);
    for (let t = 0; t < N; t++) { let s = 0; for (const f of tones) s += Math.sin((2 * Math.PI * f * t) / TONE_RATE); x[t] = volts * s; }
    const y = C.run(doc, settings, x, TONE_RATE, 1, null).out, from = settle * P;
    let mean = 0, top = -Infinity, bottom = Infinity;
    for (let t = from; t < N; t++) { mean += y[t]; top = Math.max(top, y[t]); bottom = Math.min(bottom, y[t]); }
    mean /= keep * P;
    const amps = [0];
    for (let k = 1; k <= 40; k++) {
      let re = 0, im = 0;
      for (let t = 0; t < keep * P; t++) { const v = y[from + t] - mean, a = (2 * Math.PI * k * t) / P; re += v * Math.cos(a); im -= v * Math.sin(a); }
      amps.push((2 * Math.hypot(re, im)) / (keep * P));
    }
    const wave = Array.from({ length: 241 }, (_, i) => y[N - 2 * P + Math.min(2 * P - 1, Math.round((i * 2 * P) / 240))]);
    return { base, amps, top, bottom, mean, wave };
  }

  // ---- the circuit, as a lesson sees it ----
  const SWEEP = Array.from({ length: 241 }, (_, i) => 30 * Math.pow(600, i / 240)); // 30 Hz to 18 kHz

  const WIDE = Array.from({ length: 201 }, (_, i) => Math.pow(10, i / 20 - 3)); // 0.001 Hz to 10 MHz: far past hearing, for basscut() and treblecut()

  /* A scope: the circuit run from the moment it's switched on, every point watched. For circuits that
     run from the wall, like a power supply. `scope.seconds` long, sampled `scope.rate` times a second (SCOPE_RATE
     unless it says: a long, slow scope can sample less often). `scope.connect: { at, parts }` clips resistors on
     partway through, as you'd clip on a discharge tool: they're off the circuit until `at` seconds in, then on
     with their value. The run stops there and carries on from where everything was, so the wall must be
     switched off by then (lesson.py checks). */
  const SCOPE_RATE = 24000; // plenty for 60 Hz and the short pulses a rectifier passes
  const OPEN = 1e9;         // a resistor that isn't connected
  const points = (doc) => [...new Set(Object.values(doc.parts).flatMap((p) => (Array.isArray(p.pins) ? p.pins : Object.values(p.pins))))].filter((n) => n !== "gnd");
  const runs = new WeakMap(); // recent runs of each circuit, so one change re-runs it once, not once per sentence
  function trace(doc, settings, scope, volts = 1) { // scope.tone: a steady tone into the input, `volts` at its peak
    const memo = runs.get(doc) || new Map(), rate = scope.rate || SCOPE_RATE, hook = scope.connect;
    const key = [scope.seconds, scope.tone, volts, rate, JSON.stringify(hook || null)] + JSON.stringify(settings);
    runs.set(doc, memo);
    if (memo.has(key)) return memo.get(key);
    const n = Math.round(scope.seconds * rate), x = new Float64Array(n), watch = points(doc);
    if (scope.tone) for (let t = 0; t < n; t++) x[t] = volts * Math.sin((2 * Math.PI * scope.tone * t) / rate);
    // watching a tone, the amp is already on; with no tone, the scope watches it switch on (as in the power supply lesson)
    const start = scope.tone ? C.idle(doc, settings) : null;
    let waves;
    if (!hook) waves = C.run(doc, settings, x, rate, 1, null, watch, [], { start }).watched;
    else {
      const k = Math.min(n, Math.round(hook.at * rate)), before = { ...settings }, after = { ...settings };
      for (const id of hook.parts) before[id] = OPEN;
      for (const id in doc.parts) if (doc.parts[id].kind === "mains") { // the clock starts again for the second run
        const off = settings[id + ".off"] ?? Infinity;
        after[id + ".off"] = Math.max(0, off - hook.at);
      }
      const a = C.run(doc, before, x.subarray(0, k), rate, 1, null, watch, [], { start, hold: true });
      const b = C.run(doc, after, x.subarray(k), rate, 1, null, watch, [], { start: a.state });
      waves = Object.fromEntries(watch.map((p) => { const w = new Float64Array(n); w.set(a.watched[p]); w.set(b.watched[p], k); return [p, w]; }));
    }
    const out = { rate, n, waves };
    memo.set(key, out);
    if (memo.size > 24) memo.delete(memo.keys().next().value);
    return out;
  }
  function env(doc, settings, compare, extra = {}) {
    const value = (id) => (settings && id in settings ? settings[id] : doc.parts[id].kind === "pot" ? doc.parts[id].position : doc.parts[id].value);
    const pot = (id) => { const p = doc.parts[id]; if (p?.kind !== "pot") throw Error(`${id} isn't a knob`); return p; };
    const track = (id) => (settings && settings[id + ".track"]) || pot(id).value;
    const share = (id) => C.taper(pot(id).taper, value(id));
    const curve = {}, at = (set, f, node) => C.response(doc, set, [f], node)[0];
    let rest = null;
    const sweep = (set = settings) => (curve[JSON.stringify(set)] ??= C.response(doc, set, SWEEP));
    const { tone, scope, ...more } = extra, tones = tone == null ? null : [].concat(tone), spec = {}, traces = {};
    const scoped = (which) => { // this setting (or the comparison) on the scope
      if (!scope) throw Error("this step has no scope");
      const set = which === "compare" ? compare : settings;
      return (traces[JSON.stringify(set)] ??= trace(doc, set, scope, extra.input_volts ?? 1));
    };
    const wave = (node, which) => { const w = scoped(which).waves[node]; if (!w) throw Error(`no point called ${node}`); return w; };
    const settled = (node, which) => { // the end of the run: its last 1/30 s (two cycles of the wall's 60 Hz), once things have settled
      const r = scoped(which), from = Math.max(0, r.n - Math.round(r.rate / 30));
      return wave(node, which).subarray(from);
    };
    const tonal = (which) => { // the steady tone's spectrum, in this setting or the comparison
      if (!tones) throw Error("this step has no tone");
      const set = which === "compare" ? compare : settings;
      return (spec[JSON.stringify(set)] ??= spectrum(doc, set, tones, extra.input_volts ?? 1));
    };
    const edge = (dir) => { // from the curve's highest point, out to where it has fallen 3 dB: up in pitch (1) or down (-1)
      const g = (curve["wide" + JSON.stringify(settings)] ??= C.response(doc, settings, WIDE));
      let k = 0; for (let j = 1; j < g.length; j++) if (g[j] > g[k]) k = j;
      const ref = g[k] / Math.SQRT2;
      while (g[k] >= ref) if (!((k += dir) in g)) return WIDE[k - dir]; // it never falls that far
      let inside = WIDE[k - dir], outside = WIDE[k];
      for (let i = 0; i < 20; i++) { const f = Math.sqrt(inside * outside); if (at(settings, f) >= ref) inside = f; else outside = f; }
      return Math.sqrt(inside * outside);
    };
    const vars = { pi: Math.PI, VT: 0.025865, ...more }; // VT: a diode's thermal voltage, kT/q at room temperature, as the solver uses
    for (const id in doc.parts) if (doc.parts[id].kind !== "opamp" && doc.parts[id].kind !== "input" && doc.parts[id].kind !== "diode") vars[id] = value(id);
    for (const id in doc.parts) if (doc.parts[id].kind === "pot") vars[id + ".track"] = track(id);
    for (const id in doc.parts) if (doc.parts[id].kind === "input") vars[id] = settings?.[id] ?? 1;      // how hard the input pushes
    // a part's model, by name: "D1.is" and "D1.n" (a diode's law), "Q1.bf" (a transistor's current gain), "V2.mu",
    // "U1.headroom", "OT.speaker.turns". A part swapped for another model in this setting (D1.model: red-led,
    // Q1.model: silicon-npn) reads the one fitted.
    const library = { diode: doc.diodes, transistor: doc.transistors, rectifier: doc.tubes?.rectifier, triode: doc.tubes?.triode, pentode: doc.tubes?.pentode };
    for (const id in doc.parts) {
      const p = doc.parts[id], swap = settings?.[id + ".model"], m = (swap && library[p.kind]?.[swap]) || p.model;
      if (!m || typeof m !== "object") continue;
      for (const [k, v] of Object.entries(m)) if (typeof v === "number") vars[id + "." + k] ??= v;
      for (const [w, d] of Object.entries(m.windings || {})) for (const [k, v] of Object.entries(d)) if (typeof v === "number") vars[`${id}.${w}.${k}`] = v;
    }
    // a tube's own law, from its model (the same equations the solver runs, Koren's): plate("V1A", vpk, vgk) is a
    // triode's plate current in amps with its plate and grid that many volts from its cathode; a pentode's takes the
    // screen's voltage too, plate("V2", vpk, vg1k, vg2k). gm() and rp() are its slopes there, as a datasheet
    // gives them: mA per grid volt (in A/V) and plate volts per amp.
    const modelOf = (id) => { const p = doc.parts[id], swap = settings?.[id + ".model"]; return (swap && library[p.kind]?.[swap]) || p.model; };
    const softplus = (z) => (z > 30 ? z : Math.log1p(Math.exp(z)));
    const plate = (id, vp, vg, vg2) => {
      const t = modelOf(id), kind = doc.parts[id]?.kind;
      if (kind === "triode") { const e1 = (vp / t.kp) * softplus(t.kp * (1 / t.mu + vg / Math.sqrt(t.kvb + vp * vp))); return e1 > 0 ? (2 * Math.pow(e1, t.ex)) / t.kg1 : 0; }
      if (kind === "pentode") { const e1 = (vg2 / t.kp) * softplus(t.kp * (1 / t.mu + vg / vg2)); return e1 > 0 ? ((2 * Math.pow(e1, t.ex)) / t.kg1) * Math.atan(vp / t.kvb) : 0; }
      throw Error(`${id} isn't a tube`);
    };
    const funcs = {
      sqrt: Math.sqrt, log10: Math.log10, ln: Math.log, exp: Math.exp, abs: Math.abs, min: Math.min, max: Math.max,
      sin: Math.sin, cos: Math.cos, acos: Math.acos, // angles in radians
      plate,
      gm: (id, vp, vg, vg2) => (plate(id, vp, vg + 0.01, vg2) - plate(id, vp, vg - 0.01, vg2)) / 0.02,
      rp: (id, vp, vg, vg2) => 2 / (plate(id, vp + 1, vg, vg2) - plate(id, vp - 1, vg, vg2)),
      par: (...r) => 1 / r.reduce((s, x) => s + 1 / x, 0),            // resistors side by side
      db: (x) => 20 * Math.log10(x),
      share,                                                         // fraction of a knob's track below its wiper
      below: (id) => Math.max(track(id) * share(id), 1),             // ohms from a knob's first pin to its wiper
      above: (id) => Math.max(track(id) * (1 - share(id)), 1),       // ohms from its wiper to its last pin
      ratio: (f, node) => at(settings, f, node),                     // output (or a named point) ÷ input at a pitch
      gain: (f, node) => 20 * Math.log10(at(settings, f, node)),     // the same in dB
      dc: (node) => (rest ??= C.operating(doc, settings))[node] ?? 0, // the voltage at a point with no signal
      change: (f) => 20 * Math.log10(at(settings, f) / at(compare || settings, f)), // dB against the comparison
      compared: (f, node) => at(compare || settings, f, node),       // ratio(f, node) in the comparison setting
      swing: (id, a, b, f) => 20 * Math.log10(at({ ...settings, [id]: b }, f) / at({ ...settings, [id]: a }, f)),
      // the loudest pitch, and how loud; peak("compare") and peakgain("compare") for the comparison
      peak: (which) => { const g = sweep(which === "compare" ? compare : settings); let k = 0; for (let j = 1; j < g.length; j++) if (g[j] > g[k]) k = j; return SWEEP[k]; },
      dip: (lo, hi, which) => { // the pitch, between lo and hi, where the curve is lowest: a tone stack's mid scoop
        const g = sweep(which === "compare" ? compare : settings); let k = -1;
        for (let j = 0; j < g.length; j++) if (SWEEP[j] >= lo && SWEEP[j] <= hi && (k < 0 || g[j] < g[k])) k = j;
        return SWEEP[k];
      },
      peakgain: (which) => 20 * Math.log10(Math.max(...sweep(which === "compare" ? compare : settings))),
      bass: (node) => { // where the bass has fallen 3 dB below the level at 1 kHz; bass("x") at point x instead of the output
        const g = node ? (curve["at" + node + JSON.stringify(settings)] ??= C.response(doc, settings, SWEEP, node)) : sweep(), ref = at(settings, 1000, node) / Math.SQRT2;
        for (let j = 0; j < SWEEP.length - 1; j++) if (g[j + 1] >= ref && SWEEP[j + 1] <= 1000) {
          const t = (ref - g[j]) / (g[j + 1] - g[j]); return SWEEP[j] * Math.pow(SWEEP[j + 1] / SWEEP[j], t);
        }
        return SWEEP[0];
      },
      // the steady tone: harmonic(n) is the n-th harmonic of the first note as a fraction of that note;
      // amp(n) the same in volts; top() the wave's highest point; level(f) any pitch as a fraction of the
      // loudest; undertone() the lowest pitch present (within 40 dB of the loudest)
      harmonic: (n, which) => { const s = tonal(which), f = tones[0] / s.base; return s.amps[n * f] / s.amps[f]; },
      amp: (n, which) => { const s = tonal(which); return s.amps[(n * tones[0]) / s.base]; },
      top: (which) => tonal(which).top - tonal(which).mean,
      level: (f, which) => { const s = tonal(which); return s.amps[Math.round(f / s.base)] / Math.max(...s.amps); }, // a pitch against the loudest
      undertone: (which) => { const s = tonal(which), big = Math.max(...s.amps); return s.amps.findIndex((a) => a >= big / 100) * s.base; },
      // on the scope, at the end of the run: avg("x") the average at point x, ripple("x") how far it swings top to
      // bottom, high("x") and low("x"); when("x", t) the voltage t seconds after switching on. Add "compare"
      // for the comparison setting.
      avg: (node, which) => { const w = settled(node, which); let s = 0; for (const v of w) s += v; return s / w.length; },
      ripple: (node, which) => { const w = settled(node, which); let a = Infinity, b = -Infinity; for (const v of w) { a = Math.min(a, v); b = Math.max(b, v); } return b - a; },
      high: (node, which) => Math.max(...settled(node, which)),
      low: (node, which) => Math.min(...settled(node, which)),
      when: (node, t, which) => wave(node, which)[Math.min(scoped(which).n - 1, Math.max(0, Math.round(t * scoped(which).rate)))],
      // partial("x", n): with a steady tone on the scope, the strength of its n-th harmonic at point x, in volts
      // (n = 1 is the note itself), over the last whole cycles of the run. partial("x", 0) is its average over those
      // whole cycles: the steady part, which avg() can blur when its 1/30 s isn't a whole number of the tone's cycles.
      partial: (node, n, which) => {
        if (!scope.tone) throw Error("partial() needs a scope with a tone");
        const w = wave(node, which), r = scoped(which), P = r.rate / scope.tone;
        if (!Number.isInteger(P)) throw Error(`the scope's tone must divide ${r.rate} Hz evenly`);
        const cycles = Math.max(1, Math.min(8, Math.floor(w.length / P) - 1)), from = w.length - cycles * P;
        let mean = 0; for (let i = from; i < w.length; i++) mean += w[i]; mean /= cycles * P;
        if (n === 0) return mean;
        let re = 0, im = 0;
        for (let i = 0; i < cycles * P; i++) { const v = w[from + i] - mean, a = (2 * Math.PI * n * i) / P; re += v * Math.cos(a); im -= v * Math.sin(a); }
        return (2 * Math.hypot(re, im)) / (cycles * P);
      },
      // fallen("x", v): how many seconds after switching on point x first falls below v volts, after its highest
      // point. Never falling that far reads as the end of the run.
      fallen: (node, v, which) => {
        const w = wave(node, which), r = scoped(which);
        let top = 0; for (let i = 1; i < w.length; i++) if (w[i] > w[top]) top = i;
        for (let i = top; i < w.length; i++) if (w[i] < v) return i / r.rate;
        return w.length / r.rate;
      },
      // where a plain filter's bass cut and treble cut start: 3 dB below its curve's highest point, at any pitch, even
      // outside hearing. bass() and corner() measure from fixed pitches instead, inside the range the page draws.
      basscut: () => edge(-1),
      treblecut: () => edge(1),
      // where the treble has fallen 3 dB below the level at 100 Hz; corner("x") for the part after point x,
      // corner("x", "y") for the part between points x and y. It may be past the sweep, above hearing.
      corner: (from, to) => {
        const g = from ? (curve["from" + from + to + JSON.stringify(settings)] ??= ((o, i) => o.map((v, j) => v / i[j]))(to ? C.response(doc, settings, SWEEP, to) : sweep(), C.response(doc, settings, SWEEP, from))) : sweep();
        const ref = (from ? at(settings, 100, to) / at(settings, 100, from) : at(settings, 100)) / Math.SQRT2;
        const end = SWEEP.length - 1;
        if (g[end] >= ref && g[end - 1] >= ref) { // not down 3 dB by the end of the sweep: look above it, as far as WIDE goes
          const past = (f) => (from ? at(settings, f, to) / at(settings, f, from) : at(settings, f)) >= ref, most = WIDE[WIDE.length - 1];
          let inside = SWEEP[end], outside = inside;
          while (past(outside)) { if (outside >= most) return most; inside = outside; outside = Math.min(outside * 1.25, most); }
          for (let i = 0; i < 20; i++) { const f = Math.sqrt(inside * outside); if (past(f)) inside = f; else outside = f; }
          return Math.sqrt(inside * outside);
        }
        for (let j = end; j > 0; j--) if (g[j - 1] >= ref && SWEEP[j - 1] >= 100) {
          const t = (g[j - 1] - ref) / (g[j - 1] - g[j]); return SWEEP[j - 1] * Math.pow(SWEEP[j] / SWEEP[j - 1], t);
        }
        return SWEEP[end];
      },
    };
    return { vars, funcs };
  }
  /* On the bench (editor.js: a meter task that's done, or a fault that's fixed) a formula can also use the meter:
       ohms("b", "gnd"), diode("b", "e")   what it reads with the power off, red lead first (meter.js)
       loaded("b", 10e6)                   DC volts at a point with that many ohms from it to ground: a real meter's own
     and on a repair bench, broken. in front of any name reads the circuit with the fault still in it:
       broken.dc("c"), broken.ohms("d", "n1"), broken.RE                                                    */
  function bench(doc, settings, fault, compare) {
    const M = root.Meter || require("./meter.js"), F = root.Faults || require("./faults.js");
    const one = (d) => {
      const e = env(d, settings, compare);
      e.funcs.ohms = (a, b) => M.ohms(d, settings, a, b);
      e.funcs.diode = (a, b) => M.diode(d, settings, a, b);
      e.funcs.loaded = (n, ohms) => C.operating({ ...d, parts: { ...d.parts, "meter.load": { kind: "resistor", value: ohms, pins: [n, "gnd"] } } }, settings)[n];
      return e;
    };
    const e = one(doc);
    if (fault) {
      const bad = one({ ...doc, parts: F.apply(doc.parts, fault) });
      for (const kind of ["vars", "funcs"]) for (const [k, v] of Object.entries(bad[kind])) e[kind]["broken." + k] = v;
    }
    return e;
  }
  const calc = (text, e) => evaluate(parse(String(text)), e);

  // ---- how numbers read on the page ----
  const sig = (v, n = 2) => +v.toPrecision(n);
  const FORMAT = {
    hz: (f) => (f < 1 ? sig(f, 2) + " Hz" : f >= 1000 ? sig(f / 1000, 2) + " kHz" : (f >= 100 ? Math.round(f / 10) * 10 : Math.round(f)) + " Hz"),
    db: (d) => (Math.abs(d) < 0.05 ? "0 dB" : (d > 0 ? "+" : "−") + Math.abs(d).toFixed(1) + " dB"),
    dbabs: (d) => Math.abs(d).toFixed(1) + " dB",
    pct: (x) => (x * 100 >= 10 ? Math.round(x * 100) : sig(x * 100, 2)) + "%",
    ohms: (v) => (v >= 1e9 ? sig(v / 1e9, 3) + "G" : v >= 1e6 ? sig(v / 1e6, 3) + "M" : v >= 1e3 ? sig(v / 1e3, 3) + "k" : Math.round(v) + (Math.round(v) === 1 ? " ohm" : " ohms")),
    farads: (v) => (v >= 0.1 ? sig(v, 2) + " F" : v >= 1e-6 ? sig(v * 1e6, 2) + " µF" : v >= 1e-9 ? sig(v * 1e9, 2) + " nF" : sig(v * 1e12, 2) + " pF"),
    henries: (v) => sig(v, 3) + " H",
    times: (v) => (v < 10 ? sig(v, 2) : Math.round(v)) + "×",
    volts: (v) => (Math.abs(v) < 0.1 ? sig(v * 1000, 2) + " mV" : (Math.abs(v) < 1 ? sig(v, 2) : sig(v, 3)) + " V"),
    ma: (v) => sig(v * 1000, 2) + " mA",
    ft: (v) => Math.round(v) + " ft",
    knob: (v) => (v * 10).toFixed(1).replace(/\.0$/, ""),
    n: (v) => String(sig(v, 3)),
  };
  function fill(template, e) { // "{expr|format}" -> text
    return String(template).replace(/\{([^}|]+)(?:\|(\w+))?\}/g, (_, expr, fmt) => {
      const v = calc(expr, e);
      if (fmt && !FORMAT[fmt]) throw Error(`unknown format ${fmt}`);
      return fmt ? FORMAT[fmt](v) : String(v);
    });
  }
  // What the empty answer box suggests, for each unit a question can ask for (UNITS in engine/lesson.py)
  const EXAMPLE = { hz: "e.g. 1200 Hz", pct: "e.g. 25%", ohms: "e.g. 47k", farads: "e.g. 22n", db: "e.g. -6", volts: "e.g. 1.5 V", times: "e.g. 30×", n: "a number" };
  // How a learner's typed answer reads: "670", "670 Hz", "0.67k", "9%", "0.09"
  function readAnswer(text, unit) {
    const m = String(text).replace(/,/g, "").trim().match(/^(-?\d*\.?\d+(?:e[-+]?\d+)?)\s*([kKmMuµnp%]?)/);
    if (!m) return null;
    let v = parseFloat(m[1]);
    const s = m[2];
    if (s === "%") v /= 100;
    else if (s) v *= { k: 1e3, K: 1e3, M: 1e6, m: 1e-3, u: 1e-6, µ: 1e-6, n: 1e-9, p: 1e-12 }[s];
    if (unit === "pct" && !s && v > 1) v /= 100; // "9" for 9%
    return v;
  }

  const api = { parse, evaluate, env, bench, calc, fill, FORMAT, EXAMPLE, readAnswer, SWEEP, spectrum, TONE_RATE, trace, SCOPE_RATE, OPEN };
  if (typeof module !== "undefined") module.exports = api; else root.LessonKit = api;
})(typeof self !== "undefined" ? self : this);
