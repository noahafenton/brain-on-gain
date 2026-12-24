/* Solves any circuit described by a circuit.yaml file (sent here as JSON by build.py).
   Parts: resistors, capacitors, inductors (coils), knobs (pots), batteries, fixed sources, one input,
   op amps, diodes, transistors (NPN and PNP), tubes (triodes and pentodes), transformers (windings on
   one core, as coils with mutual inductance) and the wall socket (`mains`, a sine wave in time).
   Settings: a part's id sets its value, or a knob's position from 0 to 1. "<knob>.track" sets a knob's track.

   This is nodal analysis, the same method ngspice uses: one equation per point in the circuit,
   saying the currents into it add up to zero. Most parts are linear, so their equations are
   solved once up front. Each time step then only has to find the few nonlinear currents
   (diodes, and the op amp's speed and supply limits) with Newton's method.
   The tests compare the results with ngspice, so change it with care. */
(function (root) {
  const GROUND = "gnd", SMALLEST_OHMS = 1, VT = 0.025865, GMIN = 1e-12;

  /* The WebAssembly kernel (kernel/kernel.c): run()'s per-step loop, about two and a half times as fast. Loaded from
     site/kernel-wasm.js where that's been included; until then, and anywhere it isn't, run() steps in JavaScript and
     gets the same answers to rounding (tests/test_kernel.py). useKernel(null) turns it off. */
  let kernel = null;
  function useKernel(module) {
    if (!module) return (kernel = null);
    const instance = new WebAssembly.Instance(module, {});
    kernel = { exports: instance.exports, memory: instance.exports.memory };
    return kernel;
  }
  function arena(k, bytes) { // room for one run's arrays in the kernel's memory, handed out in order
    const x = k.exports, PAGE = 65536;
    x.reset();
    const need = x.used() + bytes + 16 * 40 - k.memory.buffer.byteLength; // 16 bytes' alignment for each array
    if (need > 0) k.memory.grow(Math.ceil(need / PAGE));
    const view = (Type, n) => new Type(k.memory.buffer, x.grab(n * Type.BYTES_PER_ELEMENT), n).fill(0); // the last run's numbers are still there
    return { f64: (n) => view(Float64Array, n), i32: (n) => view(Int32Array, n), u8: (n) => view(Uint8Array, n) };
  }
  const wasmBytes = (b64) => (typeof Buffer !== "undefined" ? Buffer.from(b64, "base64") : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  let ready = Promise.resolve(); // settles once the kernel is in place, or can't be: a worker waits for it before long work
  if (typeof module !== "undefined" && typeof require !== "undefined") { // Node (the tests): load it now
    try { useKernel(new WebAssembly.Module(wasmBytes(require("./kernel-wasm.js")))); } catch { kernel = null; }
  } else if (root.KERNEL_WASM && typeof WebAssembly !== "undefined") { // pages and workers: compile it in the background
    ready = WebAssembly.compile(wasmBytes(root.KERNEL_WASM)).then(useKernel, () => {});
  }
  const LEAK = 1e9; // ohms from each transformer winding to ground: its insulation, and a reference for a floating winding
  const RAIL_DIODE = { is: 1e-12, n: 0.5, rs: 1, cjo: 0 }; // how sharply an op amp's output stops at its limit

  /* Each nonlinear part's law reads its controlling voltages v[at], v[at + 1], ... and writes its
     current into cur[k], and how fast the current changes with each voltage into slope[at + i].
     Most parts (a diode, each junction of a transistor) have one controlling voltage; a tube has
     two or three. `one` turns a law of a single voltage x into that form. */
  // Each law and limit also carries `code`: its type and numbers, for the WebAssembly kernel (kernel/kernel.c), which
  // works them out the same way.
  const coded = (f, code) => Object.assign(f, { code });
  const one = (f) => coded((v, at, cur, slope, k) => f(v[at], cur, slope, k, at), f.code);
  const diodeLaw = (m) => { // a diode junction
    const a = 1 / (m.n * VT), is = m.is;
    return coded((v, cur, slope, k, s) => { const e = Math.exp(Math.min(v * a, 80)); cur[k] = is * (e - 1) + GMIN * v; slope[s] = is * a * e + GMIN; }, [1, is, a]);
  };
  /* How far a diode's voltage may move in one Newton step: the junction limiting ngspice uses.
     Past the knee, the current grows so fast that a full step would overflow, so the step is
     taken on a log scale instead. */
  const diodeLimit = (m) => {
    const vt = m.n * VT, knee = vt * Math.log(vt / (Math.SQRT2 * m.is));
    return coded((next, was) => {
      if (next > knee && Math.abs(next - was) > 2 * vt) {
        if (was > 0) { const arg = 1 + (next - was) / vt; return arg > 0 ? was + vt * Math.log(arg) : knee; }
        return vt * Math.log(next / vt);
      }
      return next;
    }, [1, vt, knee]);
  };
  const limitTo = (most) => coded((next, was) => was + Math.max(-most, Math.min(most, next - was)), [2, most]); // a tube's voltages move at most this far per Newton step
  const stepLimit = limitTo(0.5);

  /* Tubes: Norman Koren's equations, as in his SPICE listings ("Improved vacuum tube models for SPICE
     simulations", Glass Audio, 1996). engine/circuit.py writes the same ones for ngspice.
     softplus(z) = ln(1 + e^z), written so it never overflows; logistic(z) is its slope. */
  const softplus = (z) => Math.max(z, 0) + Math.log1p(Math.exp(-Math.abs(z)));
  const logistic = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
  // A triode's plate current from its grid and plate voltages (both from the cathode):
  //   E1 = (Vpk / kp) ln(1 + exp(kp (1/mu + Vgk / sqrt(kvb + Vpk²))))    Ip = 2 E1^ex / kg1 when E1 > 0
  const triodeLaw = (t) => coded((v, at, cur, slope, k) => {
    const vg = v[at], vp = v[at + 1], q = Math.sqrt(t.kvb + vp * vp), z = t.kp * (1 / t.mu + vg / q);
    const e1 = (vp / t.kp) * softplus(z);
    if (!(e1 > 0)) { cur[k] = 0; slope[at] = 0; slope[at + 1] = 0; return; }
    const sig = logistic(z), pw = Math.pow(e1, t.ex), di = (2 * t.ex * pw) / (e1 * t.kg1);
    cur[k] = (2 * pw) / t.kg1;
    slope[at] = di * ((vp * sig) / q);                                           // dIp/dVgk
    slope[at + 1] = di * (softplus(z) / t.kp - (sig * vg * vp * vp) / (q * q * q)); // dIp/dVpk
  }, [2, t.mu, t.ex, t.kg1, t.kp, t.kvb]);
  // A pentode's plate current from its control grid, screen and plate voltages:
  //   E1 = (Vg2k / kp) ln(1 + exp(kp (1/mu + Vg1k / Vg2k)))    Ip = 2 E1^ex / kg1 × atan(Vpk / kvb)
  const pentodeLaw = (t) => coded((v, at, cur, slope, k) => {
    const g1 = v[at], g2 = Math.max(v[at + 1], 1e-9), vp = v[at + 2], z = t.kp * (1 / t.mu + g1 / g2);
    const e1 = (g2 / t.kp) * softplus(z);
    if (!(e1 > 0) || !(v[at + 1] > 0)) { cur[k] = 0; slope[at] = 0; slope[at + 1] = 0; slope[at + 2] = 0; return; }
    const sig = logistic(z), pw = Math.pow(e1, t.ex), a = Math.atan(vp / t.kvb), di = (2 * t.ex * pw) / (e1 * t.kg1);
    cur[k] = ((2 * pw) / t.kg1) * a;
    slope[at] = di * sig * a;                                         // dIp/dVg1k
    slope[at + 1] = di * (softplus(z) / t.kp - (sig * g1) / g2) * a;  // dIp/dVg2k
    slope[at + 2] = ((2 * pw) / t.kg1) * (t.kvb / (t.kvb * t.kvb + vp * vp)); // dIp/dVpk
  }, [3, t.mu, t.ex, t.kg1, t.kp, t.kvb]);
  // ...and its screen current: Ig2 = (Vg2k / mu + Vg1k)^ex / kg2 when that's positive.
  const screenLaw = (t) => coded((v, at, cur, slope, k) => {
    const u = v[at + 1] / t.mu + v[at];
    if (!(u > 0)) { cur[k] = 0; slope[at] = 0; slope[at + 1] = 0; return; }
    const pw = Math.pow(u, t.ex), d = (t.ex * pw) / (u * t.kg2);
    cur[k] = pw / t.kg2; slope[at] = d; slope[at + 1] = d / t.mu;
  }, [4, t.mu, t.ex, t.kg2]);
  // A vacuum diode (each half of a rectifier tube): I = k V^ex from plate to cathode, nothing the other way
  const vacuumLaw = (t) => coded((v, cur, slope, k, s) => {
    if (!(v > 0)) { cur[k] = GMIN * v; slope[s] = GMIN; return; }
    const p = Math.pow(v, t.ex); cur[k] = t.k * p + GMIN * v; slope[s] = (t.ex * t.k * p) / v + GMIN;
  }, [5, t.k, t.ex]);
  const GRID_DIODE = { is: 1e-9, n: 1, cjo: 0 }; // grid current, once the grid goes positive: through rgi into this
  // The op amp's input stage: gm * v when small (solved as linear), leveling off at imax. This is the leveling-off part.
  // Its supply current follows the same shape.
  const slewLaw = (gm, imax) => coded((v, cur, slope, k, s) => { const t = Math.tanh((gm * v) / imax); cur[k] = imax * t - gm * v; slope[s] = -gm * t * t; }, [6, gm, imax]);

  const SUPPLY_KNEE = 2; // volts: an op amp's supply current is steady above a few of these, and fades to nothing below (as engine/circuit.py)

  // Break every part into the simplest pieces: resistors, capacitors, voltage sources, linear
  // controlled currents (G), and nonlinear parts (N). A nonlinear part's current depends on the
  // voltages across its `ins` (pairs of points [p, m]), and each entry [from, to, scale] in `outs`
  // carries scale × that current out of `from` and into `to`. A diode has one input and one
  // output; a transistor junction has two outputs: a little to its base, the rest across to the
  // other side. A tube's plate current has two inputs (grid and plate), or three in a pentode.
  function pieces(doc, settings) {
    const v = (id) => (settings && id in settings ? settings[id] : doc.parts[id].kind === "pot" ? doc.parts[id].position : doc.parts[id].value);
    const R = [], C = [], L = [], V = [], G = [], N = [], rails = [], fed = {};
    const M = [], S = []; // coils sharing a core [coil, other coil, mutual henries]; sine sources (the wall socket)
    const junction = (p, m, outs, law, limit, id) => N.push({ ins: [[p, m]], outs, law: one(law), limits: [limit], id });
    let input = null;
    // a point a battery holds steady by itself, whatever is drawn from it
    const held = (point) => Object.values(doc.parts).some((p) => (p.kind === "battery" || p.kind === "source") && p.pins.includes(point) && p.pins.includes(GROUND));
    const diode = (id, anode, cathode, m) => {
      let j = anode;
      if (m.rs > 0) { j = id + ".junction"; R.push([anode, j, m.rs]); }
      junction(j, cathode, [[j, cathode, 1]], diodeLaw(m), diodeLimit(m), id);
      if (m.cjo > 0) C.push([j, cathode, m.cjo]);
    };
    for (const [id, p] of Object.entries(doc.parts)) {
      const [a, b, c] = Array.isArray(p.pins) ? p.pins : [];
      if (p.kind === "resistor") R.push([a, b, v(id)]);
      else if (p.kind === "capacitor") C.push([a, b, v(id)]);
      else if (p.kind === "inductor") L.push([a, b, v(id)]);
      else if (p.kind === "battery" || p.kind === "source") V.push([a, b, v(id)]);
      else if (p.kind === "input") { input = V.length; V.push([a, b, 0]); }
      else if (p.kind === "mains") { // value in volts RMS, as the wall is rated; "<id>.off" switches it off that many seconds in
        S.push({ k: V.length, amp: v(id) * Math.SQRT2, freq: p.freq || 60, off: (settings && settings[id + ".off"]) ?? Infinity }); V.push([a, b, 0]);
      }
      else if (p.kind === "grid") { // just a tube's grid: the current it draws once driven positive, and its capacitance (see blocks)
        diode(id + ".grid", p.pins.grid, p.pins.cathode, { ...GRID_DIODE, rs: p.model.rgi + 1 });
        if (p.model.ccg > 0) C.push([p.pins.grid, p.pins.cathode, p.model.ccg]);
      }
      else if (p.kind === "drive") { // a point another block worked out: it sits at `rest`, then follows `samples` (one per step)
        S.push({ k: V.length, samples: p.samples, rest: p.rest }); V.push([a, b, p.rest]);
      }
      else if (p.kind === "transformer") { // windings on one core: each a coil behind its own resistance, all linked
        const m = p.model, used = p.windings || Object.keys(m.windings), first = L.length;
        used.forEach((name, w) => {
          const wd = m.windings[name], a = p.pins[2 * w], b = p.pins[2 * w + 1], inner = `${id}.${name}`;
          R.push([a, inner, Math.max(wd.ohms, 1e-3)]);
          R.push([inner, GROUND, LEAK]); // windings are insulated from each other: this keeps a floating one in place
          L.push([inner, b, m.henries * wd.turns * wd.turns]);
        });
        for (let x = first; x < L.length; x++) for (let y = first; y < L.length; y++) if (x !== y) M.push([x, y, m.coupling * Math.sqrt(L[x][2] * L[y][2])]);
      }
      else if (p.kind === "pot") { // a knob is two resistors that always add up to the track
        const share = taper(p.taper, v(id)), track = (settings && settings[id + ".track"]) || p.value;
        if (a !== b) R.push([a, b, Math.max(track * share, SMALLEST_OHMS)]); // a pot with its wiper tied to one end
        if (b !== c) R.push([b, c, Math.max(track * (1 - share), SMALLEST_OHMS)]); // is a single variable resistor
      } else if (p.kind === "diode") diode(id, a, b, (settings && doc.diodes?.[settings[id + ".model"]]) || p.model);
      else if (p.kind === "transistor") { // Ebers-Moll, the same model engine/circuit.py writes for ngspice
        const swap = settings && settings[id + ".model"], m = (swap && doc.transistors?.[swap]) || p.model;
        if (swap && !doc.transistors?.[swap]) throw Error(`${id}: no transistor model ${swap}`);
        const c = p.pins.collector, e = p.pins.emitter, j = { is: m.is, n: m.nf || 1 };
        let base = p.pins.base;
        if (m.rb > 0) { base = id + ".base"; R.push([p.pins.base, base, m.rb]); }
        const law = diodeLaw(j), limit = diodeLimit(j), back = diodeLaw({ is: m.is, n: m.nr || 1 }), backLimit = diodeLimit({ is: m.is, n: m.nr || 1 });
        if (m.type === "pnp") { // the same, with every current reversed
          junction(e, base, [[e, base, 1 / m.bf], [e, c, 1]], law, limit, id + " forward");
          junction(c, base, [[c, base, 1 / m.br], [c, e, 1]], back, backLimit, id + " reverse");
        } else {
          junction(base, e, [[base, e, 1 / m.bf], [c, e, 1]], law, limit, id + " forward");
          junction(base, c, [[base, c, 1 / m.br], [e, c, 1]], back, backLimit, id + " reverse");
        }
        if (m.cje > 0) C.push([base, e, m.cje]);
        if (m.cjc > 0) C.push([base, c, m.cjc]);
      }
      else if (p.kind === "opamp") { // same model as engine/circuit.py writes for ngspice
        const m = p.model, pin = p.pins, x = id + ".x", hi = id + ".hi", lo = id + ".lo";
        R.push([pin.plus, pin.minus, m.rin]);
        G.push([GROUND, x, pin.plus, pin.minus, m.gm]); // input difference drives x...
        junction(pin.plus, pin.minus, [[GROUND, x, 1]], slewLaw(m.gm, m.imax), stepLimit, id); // ...up to a speed limit
        R.push([x, GROUND, m.rp]);
        C.push([x, GROUND, m.cc]);
        V.push([pin.power, hi, m.headroom]); // x can't go above the supply minus the headroom...
        V.push([lo, GROUND, m.headroom]);   // ...or below ground plus the headroom
        diode(id + ".top", x, hi, RAIL_DIODE);
        diode(id + ".bottom", lo, x, RAIL_DIODE);
        rails.push(N.length - 2, N.length - 1);
        G.push([GROUND, pin.out, x, GROUND, 1 / m.ro]); // output copies x, through the output resistor
        R.push([pin.out, GROUND, m.ro]);
        const chip = m.name + " " + pin.power, nth = fed[chip] = (fed[chip] ?? -1) + 1; // op amps of one type on one supply share chips, and each chip's current is drawn once
        if (m.supply_a > 0 && nth % (m.per_chip || 1) === 0 && !held(pin.power)) { // the current it runs on: supply_a × tanh(volts ÷ SUPPLY_KNEE). Straight off a battery it changes nothing, so it's left out.
          const slope = m.supply_a / SUPPLY_KNEE;
          G.push([pin.power, GROUND, pin.power, GROUND, slope]);
          junction(pin.power, GROUND, [[pin.power, GROUND, 1]], slewLaw(slope, m.supply_a), limitTo(5), id + " supply");
        }
      } else if (p.kind === "rectifier") { // same as engine/circuit.py: a vacuum diode from each plate to the cathode
        const swap = settings && settings[id + ".model"], t = (swap && doc.tubes?.rectifier?.[swap]) || p.model;
        for (const plate of ["plate1", "plate2"]) junction(p.pins[plate], p.pins.cathode, [[p.pins[plate], p.pins.cathode, 1]], vacuumLaw(t), limitTo(20), `${id} ${plate}`);
      } else if (p.kind === "triode" || p.kind === "pentode") {
        const swap = settings && settings[id + ".model"], t = (swap && doc.tubes?.[p.kind]?.[swap]) || p.model; // a tube swapped for another in the same socket
        const { plate, grid, cathode } = p.pins, screen = p.pins.screen;
        if (p.kind === "triode") {
          N.push({ ins: [[grid, cathode], [plate, cathode]], outs: [[plate, cathode, 1]], law: triodeLaw(t), limits: [limitTo(2), limitTo(50)], id });
          if (t.cgp > 0) C.push([grid, plate, t.cgp]);
        } else {
          N.push({ ins: [[grid, cathode], [screen, cathode], [plate, cathode]], outs: [[plate, cathode, 1]], law: pentodeLaw(t), limits: [limitTo(2), limitTo(50), limitTo(50)], id });
          N.push({ ins: [[grid, cathode], [screen, cathode]], outs: [[screen, cathode, 1]], law: screenLaw(t), limits: [limitTo(2), limitTo(50)], id: id + " screen" });
          if (t.cpg > 0) C.push([grid, plate, t.cpg]);
        }
        diode(id + ".grid", grid, cathode, { ...GRID_DIODE, rs: t.rgi + 1 });
        if (t.ccg > 0) C.push([grid, cathode, t.ccg]);
        if (t.ccp > 0) C.push([cathode, plate, t.ccp]);
      } else throw Error(`${id}: the browser can't solve a ${p.kind} yet`);
    }
    const names = [...new Set([...R, ...C, ...L, ...V].flatMap((e) => [e[0], e[1]]).concat(G.flatMap((g) => g.slice(0, 4)), N.flatMap((n) => [...n.ins.flat(), ...n.outs.flatMap((o) => [o[0], o[1]])])))].filter((n) => n !== GROUND);
    const at = Object.fromEntries(names.map((n, i) => [n, i]));
    // Each nonlinear part's controlling voltages, in order: part k's are rows start[k] to start[k + 1] - 1.
    const start = new Int32Array(N.length + 1);
    N.forEach((e, k) => { start[k + 1] = start[k] + e.ins.length; });
    const owner = new Int32Array(start[N.length]);
    N.forEach((e, k) => owner.fill(k, start[k], start[k + 1]));
    // unknowns: a voltage at each point, then the current through each source and each coil
    return { R, C, L, M, V, S, G, N, rails, input, names, at, start, owner, rowsN: start[N.length], coil: names.length + V.length, size: names.length + V.length + L.length };
  }

  const index = (net, name) => (name === GROUND ? -1 : net.at[name]);

  /* How much of the track sits between the first pin and the wiper, for a knob turned `pos` of the way.
     Linear tracks change evenly. Audio tracks (used for volume) change slowly at first: about 10%
     of the track at half way, like the common "A" taper. Reverse audio ("C") is its mirror image. */
  function taper(kind, pos) {
    if (kind === "audio") return (Math.pow(10, 2 * pos) - 1) / 99;
    if (kind === "reverse") return 1 - taper("audio", 1 - pos);
    return pos;
  }
  // The other way round: where to turn a knob so this share of the track is before the wiper.
  function untaper(kind, share) {
    if (kind === "audio") return Math.log10(99 * share + 1) / 2;
    if (kind === "reverse") return 1 - untaper("audio", 1 - share);
    return share;
  }

  // The linear equations. `cap` is how much a capacitor conducts and `coil` how much a coil resists
  // a change in current (the step method decides both).
  function linear(net, cap, coil = () => 0) {
    const n = net.size, A = new Float64Array(n * n), i = (name) => index(net, name);
    const add = (r, c, x) => { if (r >= 0 && c >= 0) A[r * n + c] += x; };
    const two = (a, b, g) => { add(a, a, g); add(b, b, g); add(a, b, -g); add(b, a, -g); };
    for (const [a, b, ohms] of net.R) two(i(a), i(b), 1 / ohms);
    for (const [a, b, c] of net.C) two(i(a), i(b), cap(c));
    for (const [from, to, p, m, g] of net.G) { add(i(to), i(p), -g); add(i(to), i(m), g); add(i(from), i(p), g); add(i(from), i(m), -g); }
    net.V.forEach(([a, b], k) => { const row = net.names.length + k; add(i(a), row, 1); add(row, i(a), 1); add(i(b), row, -1); add(row, i(b), -1); });
    net.L.forEach(([a, b, henries], k) => { // a coil: its current flows from a to b, and v(a) - v(b) = coil * current
      const row = net.coil + k;
      add(i(a), row, 1); add(i(b), row, -1); add(row, i(a), 1); add(row, i(b), -1); add(row, row, -coil(henries));
    });
    for (const [k, j, henries] of net.M) add(net.coil + k, net.coil + j, -coil(henries)); // and the voltage the other windings induce
    return A;
  }

  function factor(A, n) { // LU with partial pivoting; returns a solver that works in place
    const a = Float64Array.from(A), perm = new Int32Array(n);
    for (let k = 0; k < n; k++) {
      let p = k;
      for (let r = k + 1; r < n; r++) if (Math.abs(a[r * n + k]) > Math.abs(a[p * n + k])) p = r;
      if (Math.abs(a[p * n + k]) < 1e-300) throw Error("the circuit has a point with no path to ground");
      perm[k] = p;
      if (p !== k) for (let c = 0; c < n; c++) { const t = a[k * n + c]; a[k * n + c] = a[p * n + c]; a[p * n + c] = t; }
      for (let r = k + 1; r < n; r++) {
        const f = (a[r * n + k] /= a[k * n + k]);
        if (f) for (let c = k + 1; c < n; c++) a[r * n + c] -= f * a[k * n + c];
      }
    }
    return (b) => {
      for (let k = 0; k < n; k++) { const p = perm[k]; if (p !== k) { const t = b[k]; b[k] = b[p]; b[p] = t; } }
      for (let r = 1; r < n; r++) { let s = b[r]; for (let c = 0; c < r; c++) s -= a[r * n + c] * b[c]; b[r] = s; }
      for (let r = n - 1; r >= 0; r--) { let s = b[r]; for (let c = r + 1; c < n; c++) s -= a[r * n + c] * b[c]; b[r] = s / a[r * n + r]; }
      return b;
    };
  }

  /* Solve the linear part once, for every way it can be pushed: the fixed sources, the input,
     each capacitor's memory, and each nonlinear current. Then any voltage we care about is a
     short sum of those, and each step only has to solve for the nonlinear currents. */
  function reduce(net, capG, histG, watch, coilZ = () => 0, coilH = () => 0) {
    const n = net.size, solve = factor(linear(net, capG, coilZ), n), i = (name) => index(net, name);
    const cols = [];
    const col = (fill) => { const b = new Float64Array(n); fill(b); cols.push(solve(b)); };
    col((b) => net.V.forEach(([, , volts], k) => { if (k !== net.input) b[net.names.length + k] = volts; }));
    col((b) => { if (net.input !== null) b[net.names.length + net.input] = 1; }); // (a circuit run from the wall may have no input)
    for (const { k } of net.S) col((b) => { b[net.names.length + k] = 1; }); // each sine source, scaled each step
    for (const [a, c, cap] of net.C) col((b) => { const g = histG(cap); if (i(a) >= 0) b[i(a)] += g; if (i(c) >= 0) b[i(c)] -= g; });
    net.L.forEach(([, , henries], j) => col((b) => { // coil j's memory pushes on its own row, and on every coil it's linked to
      b[net.coil + j] = -coilH(henries);
      for (const [k, jj, m] of net.M) if (jj === j) b[net.coil + k] -= coilH(m);
    }));
    for (const e of net.N) col((b) => { for (const [from, to, k] of e.outs) { if (i(to) >= 0) b[i(to)] += k; if (i(from) >= 0) b[i(from)] -= k; } });
    // rows: each nonlinear part's controlling voltage, what each capacitor and coil remembers
    // (its voltage, its current), then the watched points
    const rows = [...net.N.flatMap((e) => e.ins.map(([p, m]) => [i(p), i(m)])), ...net.C.map(([a, c]) => [i(a), i(c)]),
                  ...net.L.map((_, k) => [net.coil + k, -1]), ...watch.map((w) => [i(w), -1])];
    const W = rows.map(([p, m]) => Float64Array.from(cols, (z) => (p >= 0 ? z[p] : 0) - (m >= 0 ? z[m] : 0)));
    return { W, K: net.N.length, R: net.rowsN, nc: net.C.length + net.L.length, ns: net.S.length };
  }

  /* Find the nonlinear currents: v = base + W * law(v), by Newton's method with limited steps.
     The unknowns are every nonlinear part's controlling voltages (one row each). Parts that are
     barely conducting (an op amp inside its limits, a diode well below its turn-on, a tube past
     cutoff) are updated directly; only the active ones go into Newton's equations. */
  const busy = (work, slope, k, tol = 1e-6) => {
    for (let a = work.start[k]; a < work.start[k + 1]; a++) if (Math.abs(slope[a] * work.self[k]) > tol) return true;
    return false;
  };
  function newton(net, W, base, v, cur, slope, limit, tries, work) {
    const K = net.N.length, R = net.rowsN, off = W[0].length - K, { J, r, act, d, evals, owner, start, limits } = work;
    for (let it = 0; it < tries; it++) {
      for (let k = 0; k < K; k++) evals[k](v, cur, slope);
      let n = 0;
      for (let k = 0; k < K; k++) if (busy(work, slope, k)) for (let a = start[k]; a < start[k + 1]; a++) act[n++] = a;
      work.iterations++;
      let worst = 0;
      // the voltages these currents produce, and how far off each guess is
      for (let a = 0; a < R; a++) {
        let s = base[a];
        const row = W[a];
        for (let k = 0; k < K; k++) s += row[off + k] * cur[k];
        r[a] = v[a] - s;
      }
      // Newton's step for the active rows (small and dense): column b moves its part's current by slope[b]
      for (let i = 0; i < n; i++) {
        const row = W[act[i]];
        for (let j = 0; j < n; j++) { const b = act[j]; J[i * n + j] = (i === j ? 1 : 0) - row[off + owner[b]] * slope[b]; }
      }
      for (let i = 0; i < n; i++) d[i] = r[act[i]];
      solveDense(J, d, n);
      // active rows take Newton's step; the rest move straight to where the others put them
      for (let i = 0; i < n; i++) r[act[i]] = d[i];
      for (let a = 0; a < R; a++) {
        const next = limits[a](v[a] - r[a], v[a]);
        worst = Math.max(worst, Math.abs(next - v[a]));
        v[a] = next;
      }
      if (worst < 1e-5) { for (let k = 0; k < K; k++) evals[k](v, cur, slope); return true; }
    }
    for (let k = 0; k < K; k++) evals[k](v, cur, slope);
    return false;
  }

  function solveDense(J, d, n) { // Gaussian elimination with partial pivoting, in place: d becomes the answer
    for (let k = 0; k < n; k++) {
      const kk = k * n;
      let p = k, big = Math.abs(J[kk + k]);
      for (let q = k + 1; q < n; q++) { const a = Math.abs(J[q * n + k]); if (a > big) { big = a; p = q; } }
      if (p !== k) {
        const pp = p * n;
        for (let c = k; c < n; c++) { const t = J[kk + c]; J[kk + c] = J[pp + c]; J[pp + c] = t; } // columns before k are already zero
        const t = d[k]; d[k] = d[p]; d[p] = t;
      }
      const inv = 1 / J[kk + k], dk = d[k];
      for (let q = k + 1; q < n; q++) {
        const qq = q * n, f = J[qq + k] * inv;
        if (f !== 0) { for (let c = k + 1; c < n; c++) J[qq + c] -= f * J[kk + c]; d[q] -= f * dk; }
      }
    }
    for (let k = n - 1; k >= 0; k--) { const kk = k * n; let s = d[k]; for (let c = k + 1; c < n; c++) s -= J[kk + c] * d[c]; d[k] = s / J[kk + k]; }
  }

  /* The same, faster, for stepping through sound. Parts idle in the last step stay out of Newton's
     equations; their currents are held, and they're checked once at the end. If one has woken up
     (a diode starts conducting, an op amp hits a limit), it joins and the step is solved again.
     Returns false if it couldn't settle, so the caller can solve every part together instead.

     Newton's step is worked out for the parts' currents, not their voltages. With W for how far each current moves each voltage,
     G each part's slopes, and d how far off the voltages are, (I - G W) y = G d gives how far each current moves, and then
     each voltage moves by d + W y. It's the same step, but a tube with two or three voltages has only one current, so there
     are fewer equations. The exception is a junction conducting hard: its slope can be astronomical, and d + W y the difference
     of two huge numbers. So its equation is divided through by its slope, and its voltage moves by y / slope. */
  function step(net, F, m, base, v, cur, slope, work) {
    const K = net.N.length, off = m - K, { J, d, evals, limits, on, fixed, act, start, owner, parts, move, self } = work;
    const stiff = (k) => (start[k + 1] === start[k] + 1 && Math.abs(slope[start[k]] * self[k]) > 1 ? slope[start[k]] : 0); // a junction's slope, if it's that steep
    let settled = false;
    for (let attempt = 0; attempt < K + 1; attempt++) {
      let converged = false;
      let n = 0, q = 0;
      for (let k = 0; k < K; k++) if (on[k]) { parts[q++] = k; for (let a = start[k]; a < start[k + 1]; a++) act[n++] = a; } // idle parts keep their last current
      for (let i = 0; i < n; i++) { // everything pushing on an active row except the active currents
        const row = act[i] * m + off;
        let s = base[act[i]];
        for (let k = 0; k < K; k++) if (!on[k]) s += F[row + k] * cur[k];
        fixed[i] = s;
      }
      for (let it = 0; it < 60 && n; it++) {
        work.iterations++;
        for (let k = 0; k < K; k++) if (on[k]) evals[k](v, cur, slope);
        for (let i = 0; i < n; i++) { // how far off each active voltage is
          const row = act[i] * m + off;
          let s = fixed[i];
          for (let j = 0; j < q; j++) s += F[row + parts[j]] * cur[parts[j]];
          d[act[i]] = v[act[i]] - s;
        }
        for (let j = 0; j < q; j++) {
          const k = parts[j], hard = stiff(k), jj = j * q;
          let s = 0;
          for (let c = 0; c < q; c++) J[jj + c] = 0;
          for (let a = start[k]; a < start[k + 1]; a++) {
            const g = hard ? 1 : slope[a], row = a * m + off;
            for (let c = 0; c < q; c++) J[jj + c] -= g * F[row + parts[c]];
            s += g * d[a];
          }
          J[jj + j] += hard ? 1 / hard : 1; move[j] = s;
        }
        solveDense(J, move, q);
        let worst = 0, moved = 0, limited = false;
        for (let j = 0; j < q; j++) {
          const hard = stiff(parts[j]);
          for (let a = start[parts[j]]; a < start[parts[j] + 1]; a++) {
            let by = d[a];
            if (hard) by = move[j] / hard;
            else for (let c = 0; c < q; c++) by += F[a * m + off + parts[c]] * move[c];
            const want = v[a] - by, next = limits[a](want, v[a]);
            if (next !== want) limited = true;
            worst = Math.max(worst, Math.abs(next - v[a])); moved = Math.max(moved, Math.abs(slope[a] * by)); v[a] = next;
          }
        }
        // Newton converges quadratically: what's left after a correction is roughly the correction squared, times the
        // curve's bend. Once a full (unclipped) correction is under 1 mV and moves no current by 10 µA, what's left is
        // around a microvolt, so there's no need to spend a second solve confirming it.
        if (worst < 1e-6 || (worst < 1e-3 && moved < 1e-5 && !limited)) { converged = true; break; }
      }
      if (!n) converged = true;
      if (!converged) return false;
      for (let k = 0; k < K; k++) if (on[k]) evals[k](v, cur, slope);
      // where the idle parts ended up, and whether any of them woke up
      let woke = false;
      for (let k = 0; k < K; k++) {
        if (on[k]) continue;
        for (let a = start[k]; a < start[k + 1]; a++) {
          const row = a * m + off;
          let s = base[a];
          for (let j = 0; j < K; j++) s += F[row + j] * cur[j];
          v[a] = limits[a](s, v[a]);
        }
        evals[k](v, cur, slope);
        if (busy(work, slope, k)) { on[k] = 1; woke = true; }
      }
      if (!woke) { settled = true; break; }
    }
    if (!settled) return false;
    for (let k = 0; k < K; k++) if (on[k] && !busy(work, slope, k, 1e-7)) on[k] = 0; // gone quiet: drop it next step
    return true;
  }

  const scratch = (net, W) => {
    const K = net.N.length, R = net.rowsN, off = W.length ? W[0].length - K : 0, { start, owner } = net;
    return { J: new Float64Array(R * R), r: new Float64Array(R), d: new Float64Array(R), act: new Int32Array(R), iterations: 0, fallbacks: 0, split: 0, unsettled: 0,
             on: new Uint8Array(K), fixed: new Float64Array(R), parts: new Int32Array(K), move: new Float64Array(K), start, owner,
             evals: net.N.map((e, k) => (v, cur, slope) => e.law(v, start[k], cur, slope, k)), limits: net.N.flatMap((e) => e.limits),
             // how strongly each part's current moves any controlling voltage (a transistor's
             // forward current mostly moves its other junction, not its own)
             self: Float64Array.from(net.N, (e, k) => { let most = 0; for (let j = 0; j < R; j++) most = Math.max(most, Math.abs(W[j][off + k])); return most; }) };
  };

  // The settled state with no signal: capacitors fully charged, nothing changing.
  function settle(net, watch) {
    // Every capacitor leaks a trace, so nothing floats. A big amp that's switched off is so nearly all floating that the
    // trace can be too small to settle on: then it's solved again with leakier capacitors.
    let W, K, R, nc, v, cur;
    for (const leak of [1e-12, 1e-10, 1e-8, 1e-6]) {
      ({ W, K, R, nc } = reduce(net, () => leak, () => 0, watch));
      v = new Float64Array(R); cur = new Float64Array(K);
      if (newton(net, W, Float64Array.from(W, (row) => row[0]), v, cur, new Float64Array(R), 0.1, 500, scratch(net, W))) break;
    }
    const rows = W.length, m = W[0].length;
    const y = Float64Array.from(W, (row, j) => { let s = row[0]; for (let k = 0; k < K; k++) s += row[m - K + k] * cur[k]; return s; });
    return { v, cur, y, K, R, nc, rows };
  }

  // How much the circuit lets through at each frequency, for a small signal at the input,
  // measured at `probe` (the output unless named). Diodes count as their small-signal conductance.
  function response(doc, settings, freqs, probe) {
    const net = pieces(doc, settings), at = index(net, probe || doc.output);
    if (net.N.length) {
      // the small-signal gain of each nonlinear part where it rests: an amp run from the wall, switched on (see idle)
      const rest = idle(doc, settings)?.v || settle(net, []).v, cur = new Float64Array(net.N.length), slope = new Float64Array(net.rowsN);
      net.N.forEach((e, k) => {
        e.law(rest, net.start[k], cur, slope, k);
        e.ins.forEach(([p, m], i) => { const g = slope[net.start[k] + i]; for (const [from, to, scale] of e.outs) net.G.push([from, to, p, m, g * scale]); });
      });
    }
    return freqs.map((f) => {
      const w = 2 * Math.PI * f, n = net.size, re = linear(net, () => 0), im = new Float64Array(n * n);
      net.L.forEach(([, , henries], k) => { const row = net.coil + k; im[row * n + row] -= w * henries; });
      for (const [k, j, henries] of net.M) im[(net.coil + k) * n + net.coil + j] -= w * henries;
      for (const [a, b, c] of net.C) {
        const x = index(net, a), y = index(net, b), g = w * c;
        if (x >= 0) im[x * n + x] += g; if (y >= 0) im[y * n + y] += g;
        if (x >= 0 && y >= 0) { im[x * n + y] -= g; im[y * n + x] -= g; }
      }
      const br = new Float64Array(n), bi = new Float64Array(n);
      if (net.input !== null) br[net.names.length + net.input] = 1;
      for (let k = 0; k < n; k++) { // complex elimination with partial pivoting
        let p = k, best = 0;
        for (let r = k; r < n; r++) { const m = Math.hypot(re[r * n + k], im[r * n + k]); if (m > best) { best = m; p = r; } }
        if (p !== k) {
          for (let c = 0; c < n; c++) { let t = re[k * n + c]; re[k * n + c] = re[p * n + c]; re[p * n + c] = t; t = im[k * n + c]; im[k * n + c] = im[p * n + c]; im[p * n + c] = t; }
          let t = br[k]; br[k] = br[p]; br[p] = t; t = bi[k]; bi[k] = bi[p]; bi[p] = t;
        }
        const dr = re[k * n + k], di = im[k * n + k], dd = dr * dr + di * di;
        for (let r = k + 1; r < n; r++) {
          const xr = re[r * n + k], xi = im[r * n + k];
          if (!xr && !xi) continue;
          const fr = (xr * dr + xi * di) / dd, fi = (xi * dr - xr * di) / dd;
          for (let c = k; c < n; c++) { const yr = re[k * n + c], yi = im[k * n + c]; re[r * n + c] -= fr * yr - fi * yi; im[r * n + c] -= fr * yi + fi * yr; }
          br[r] -= fr * br[k] - fi * bi[k]; bi[r] -= fr * bi[k] + fi * br[k];
        }
      }
      for (let r = n - 1; r >= 0; r--) {
        let sr = br[r], si = bi[r];
        for (let c = r + 1; c < n; c++) { sr -= re[r * n + c] * br[c] - im[r * n + c] * bi[c]; si -= re[r * n + c] * bi[c] + im[r * n + c] * br[c]; }
        const dr = re[r * n + r], di = im[r * n + r], dd = dr * dr + di * di;
        br[r] = (sr * dr + si * di) / dd; bi[r] = (si * dr - sr * di) / dd;
      }
      return Math.hypot(br[at], bi[at]);
    });
  }

  /* Play a signal through the circuit. `input` is in volts at `rate`, added on top of whatever the
     input pins sit at. Steps `over` times per sample with the second-order backward difference
     (gear) method that ngspice uses here. Returns the output and any `watch`ed points, in volts,
     and whether an op amp ran into its supply limit. */
  /* keep: points to hand back unresampled, a value per step. opts.start: a state to start from instead of the circuit at
     rest (an amp already switched on; see idle), and opts.hold: hand back the state it ends in (and what it watched). */
  function run(...args) {
    const steps = running(...args);
    for (;;) { const { done, value } = steps.next(); if (done) return value; }
  }

  /* The same, a little at a time, so a worker can send on what it has so far, or drop it for something newer. With opts.pace
     it stops every PACE samples, and yields { done, out, state(), withinRails }: how many steps it has taken, the output so far (a value per step,
     not resampled), and the state it's in. A run started from that state (opts.start) carries on as if it had never stopped (to rounding), if
     it's also told how many steps into the wall's wave it starts (opts.from). opts.lead: this many samples of the input
     come before the start, for the resampling filter to see. A run has the kernel's memory to itself, so finish one or
     drop it before starting another. */
  const PACE = 512;
  function* running(doc, settings, input, rate, over, resample, watch = [], keep = [], opts = {}) {
    // A circuit can ask to be stepped more or less finely than usual (`oversample:` in its circuit.yaml; tests/test_blocks.py
    // holds each choice against stepping eight times per sample)
    if (resample?.at && doc.oversample && doc.oversample !== over) { over = doc.oversample; resample = resample.at(over); }
    const net = pieces(doc, settings), h = 1 / (rate * over), points = [doc.output, ...watch, ...keep];
    const op = settle(net, points);
    const { W, K, R, nc, ns } = reduce(net, (c) => (1.5 * c) / h, (c) => c / h, points, (l) => (1.5 * l) / h, (l) => l / h), rows = W.length, m = W[0].length;
    const mem0 = 2 + ns, wave = (at, out) => { // each sine or driven source at step `at` (which can fall between steps), less where it rests
      const time = (at + (opts.from || 0)) * h;
      net.S.forEach((s, q) => {
        if (s.samples) { const i = Math.max(0, Math.min(s.samples.length - 1, at)), j = Math.floor(i), f = i - j; out[q] = s.samples[j] + f * ((s.samples[j + 1] ?? s.samples[j]) - s.samples[j]) - s.rest; }
        else out[q] = time < s.off ? s.amp * Math.sin(2 * Math.PI * s.freq * time) : 0;
      });
      return out;
    };
    const sines = new Float64Array(ns);
    // For the rare step that won't settle: the same circuit, stepped eight times finer with backward
    // Euler (simpler and very stable). Built only if it's ever needed.
    const SPLIT = 8, hs = h / SPLIT;
    let fine = null;
    const fineStep = (x0, x1, out, t) => {
      fine ??= reduce(net, (c) => c / hs, (c) => c / hs, points, (l) => l / hs, (l) => l / hs).W;
      const mem = L.slice(), b = new Float64Array(rows);
      let ok = true;
      for (let s = 1; s <= SPLIT; s++) {
        const xin = x0 + ((x1 - x0) * s) / SPLIT, sw = wave(t - 1 + s / SPLIT, new Float64Array(ns));
        for (let j = 0; j < rows; j++) { const row = fine[j]; let z = row[0] + row[1] * xin; for (let q = 0; q < ns; q++) z += row[2 + q] * sw[q]; for (let c = 0; c < nc; c++) z += row[mem0 + c] * mem[c]; b[j] = z; }
        if (K && !newton(net, fine, b, v, cur, slope, 0.1, 300, work)) ok = false;
        for (let j = 0; j < rows; j++) { const row = fine[j]; let t = b[j]; for (let k = 0; k < K; k++) t += row[m - K + k] * cur[k]; out[j] = t; }
        for (let c = 0; c < nc; c++) mem[c] = out[R + c];
      }
      return ok;
    };
    const fineOut = new Float64Array(rows);
    const inputId = Object.keys(doc.parts).find((id) => doc.parts[id].kind === "input"), level = (settings && settings[inputId]) ?? 1;
    const scaled = level === 1 ? input : Float64Array.from(input, (x) => x * level); // how hard the input pushes
    const up = (resample ? resample.up(scaled) : scaled).subarray((opts.lead || 0) * (resample ? over : 1)), N = up.length, P = points.length, work = scratch(net, W);
    // The run's arrays: in the WebAssembly kernel's memory when it's loaded, where kernel/kernel.c steps through them
    // (and the fallback below works on the same arrays), or ordinary arrays when it isn't.
    const k = kernel, a = k ? arena(k, 8 * (rows * m + 2 * rows + 6 * R + 3 * nc + 2 * K + N * (1 + ns + P) + R * R + 8 * K + 3 * R)
      + 8 * ((rows + 8) * (m + 1) + m + R * (K + 1) + 2 * R + K) + 4 * (K + 1 + 4 * R + net.rails.length) + K) : null; // (the second line: what the kernel lays out for itself)
    const f64 = (n) => (a ? a.f64(n) : new Float64Array(n)), i32 = (n) => (a ? a.i32(n) : new Int32Array(n));
    // The state: every capacitor's voltage and coil's current (L, and B a step before), and the voltages that control the
    // nonlinear parts (v). They're physical quantities, so a state handed over from a run at another step size carries over.
    const L = f64(nc), B = f64(nc), hist = f64(nc), v = f64(R), was = f64(R), cur = f64(K), slope = f64(R), base = f64(rows);
    L.set(opts.start ? opts.start.L : op.y.subarray(R, R + nc)); B.set(opts.start?.B || L); v.set(opts.start ? opts.start.v : op.v); was.set(opts.start?.was || v);
    const vin = f64(N), F = f64(rows * m), outs = points.map(() => f64(N)), rails = i32(net.rails.length);
    vin.set(up); rails.set(net.rails);
    W.forEach((row, j) => F.set(row, j * m));
    let railed = 0;
    const pace = PACE * over, progress = (done, hits) => ({ done, over, out: outs[0], withinRails: hits === 0, state: () => ({ v: v.slice(), was: was.slice(), L: L.slice(), B: B.slice() }) });
    // A hard step (a transistor slamming fully on, say) that the quick solve couldn't settle. Start again from the last
    // good answer and solve every junction together; if even that won't settle, take the step in eight smaller ones.
    // True if that has already worked out the step's every voltage.
    const hard = (t) => {
      work.fallbacks++;
      v.set(was);
      const done = newton(net, W, base, v, cur, slope, 0.1, 300, work);
      if (!done) {
        v.set(was);
        work.split++;
        if (!fineStep(t ? vin[t - 1] : vin[0], vin[t], fineOut, t)) work.unsettled++;
      }
      for (let k = 0; k < K; k++) work.on[k] = busy(work, slope, k) ? 1 : 0;
      if (done) return false;
      for (let j = R; j < rows; j++) if (j < R + nc) L[j - R] = fineOut[j]; else outs[j - R - nc][t] = fineOut[j];
      for (let i = 0; i < rails.length; i++) if (cur[rails[i]] > 1e-6) railed++;
      return true;
    };
    if (k) {
      const all = f64(N * ns), on = a.u8(K), self = f64(K), J = f64(R * (R + 1)), d = f64(R), fixed = f64(R), gain = f64(R + 1);
      const start = i32(K + 1), owner = i32(R), act = i32(R), col = i32(R), law = f64(8 * K), lim = f64(3 * R);
      for (let t = 0; t < N; t++) if (ns) all.set(wave(t, sines), t * ns); // the wall's wave at each step
      self.set(work.self); start.set(net.start); owner.set(net.owner);
      net.N.forEach((e, n) => law.set(e.law.code, 8 * n));
      work.limits.forEach((f, i) => lim.set(f.code, 3 * i));
      work.on = on;
      const x = k.exports, at = (t) => t.byteOffset;
      x.setup(K, R, nc, ns, P, N, at(F), at(base), at(v), at(was), at(cur), at(slope), at(L), at(B), at(hist), at(vin), at(all),
        P ? at(outs[0]) : 0, at(self), at(J), at(d), at(fixed), at(gain), at(start), at(owner), at(act), at(col), at(on), at(law), at(lim), at(rails), rails.length);
      // In chunks (2048 steps, usually): the browser first runs WebAssembly through a quick, slow compiler, and switches to its optimised code
      // only at the next call, so one call for the whole riff would never get the fast version.
      for (let t = 0; t < N; ) {
        const end = Math.min(N, (Math.floor(t / pace) + 1) * pace), stopped = x.steps(t, end);
        if (stopped < end) { if (!hard(stopped)) x.finish(stopped); t = stopped + 1; } else t = end;
        if (opts.pace && t < N && t % pace === 0) yield progress(t, railed + x.counted_railed());
      }
      railed += x.counted_railed();
      work.iterations += x.counted_iterations();
    } else for (let t = 0; t < N; t++) {
      if (opts.pace && t && t % pace === 0) yield progress(t, railed);
      for (let c = 0; c < nc; c++) { const l = L[c]; hist[c] = 2 * l - 0.5 * B[c]; B[c] = l; }
      const x = vin[t];
      if (ns) wave(t, sines);
      for (let j = 0, at = 0; j < rows; j++, at += m) {
        let s = F[at] + F[at + 1] * x;
        for (let q = 0; q < ns; q++) s += F[at + 2 + q] * sines[q];
        for (let c = 0; c < nc; c++) s += F[at + mem0 + c] * hist[c];
        base[j] = s;
      }
      if (K) {
        for (let a = 0; a < R; a++) { const now = v[a]; v[a] = 2 * now - was[a]; was[a] = now; } // start from where it's heading
        if (!step(net, F, m, base, v, cur, slope, work) && hard(t)) continue;
      }
      for (let j = R, at = R * m + m - K; j < rows; j++, at += m) {
        let s = base[j];
        for (let k = 0; k < K; k++) s += F[at + k] * cur[k];
        if (j < R + nc) L[j - R] = s; else outs[j - R - nc][t] = s;
      }
      for (let i = 0; i < rails.length; i++) if (cur[rails[i]] > 1e-6) railed++;
    }
    const back = (x) => (resample ? resample.down(x) : Float32Array.from(x));
    const watched = () => Object.fromEntries(watch.map((w, k) => [w, back(outs[k + 1])]));
    if (opts.hold) return { state: { v: Float64Array.from(v), L: Float64Array.from(L) }, watched: watched(), withinRails: railed === 0 };
    return { out: back(outs[0]), watched: watched(),
             kept: Object.fromEntries(keep.map((w, k) => [w, Float32Array.from(outs[k + 1 + watch.length])])), withinRails: railed === 0, iterations: work.iterations / N, fallbacks: work.fallbacks, split: work.split, unsettled: work.unsettled };
  }

  // The voltage at every point with no signal: where the circuit sits at rest (its bias).
  function operating(doc, settings) {
    const start = idle(doc, settings);
    if (start) return average(doc, settings, start); // run from the wall: what a meter reads with the amp on and idle
    const net = pieces(doc, settings), op = settle(net, net.names), skip = op.R + op.nc;
    return Object.fromEntries(net.names.map((n, k) => [n, op.y[skip + k]]));
  }

  /* Cutting a circuit into blocks that can be solved one after another. A circuit's `split` names points where one
     stage hands its signal to the next, such as the coupling capacitors between a phase inverter and the power tubes.
     Each block is everything joined without passing through a cut point, ground, or a fixed supply. Parts that only
     touch cut points and supplies (a grid leak to the bias supply) load both sides, so each block gets a copy. A later
     block's cut points are driven with the voltages the earlier block worked out there, so it ignores anything that
     flows back the other way: worth it only where little does, and tests/test_blocks.py checks every split against the
     whole circuit solved at once. */
  function blocks(doc) {
    const cuts = new Set(doc.split || []), parts = Object.entries(doc.parts), pinsOf = (p) => (Array.isArray(p.pins) ? p.pins : Object.values(p.pins));
    const fixed = new Set(), supply = {};
    for (const [id, p] of parts) if ((p.kind === "source" || p.kind === "battery") && pinsOf(p).includes(GROUND)) { const n = pinsOf(p).find((x) => x !== GROUND); fixed.add(n); supply[n] = id; }
    const joins = (n) => n !== GROUND && !cuts.has(n) && !fixed.has(n);
    const up = {}, find = (x) => (up[x] === x ? x : (up[x] = find(up[x])));
    const group = {};
    for (const [id, p] of parts) {
      if (supply[pinsOf(p).find((x) => x !== GROUND)] === id) continue; // the supplies go wherever they're used
      const own = pinsOf(p).filter(joins);
      if (!own.length) continue; // touches only cut points and supplies: a load, copied to each side
      for (const n of own) { up[n] ??= n; up[find(n)] = find(own[0]); }
      group[id] = own[0];
    }
    const sets = new Map();
    for (const [id] of parts) if (id in group) { const r = find(group[id]); if (!sets.has(r)) sets.set(r, new Set()); sets.get(r).add(id); }
    const all = [...sets.values()], touches = (set, n) => [...set].some((id) => pinsOf(doc.parts[id]).includes(n));
    // in order from the input: each block after the first is fed through cut points an earlier block reaches
    const first = all.find((set) => [...set].some((id) => doc.parts[id].kind === "input" || doc.parts[id].kind === "mains"));
    if (!first) throw Error("a split circuit needs its input in one of its blocks");
    const order = [first], fed = new Map([[first, []]]);
    while (order.length < all.length) {
      const next = all.find((set) => !order.includes(set) && [...cuts].some((n) => touches(set, n) && order.some((o) => touches(o, n))));
      if (!next) throw Error("part of a split circuit isn't reached through any cut point");
      fed.set(next, [...cuts].filter((n) => touches(next, n) && order.some((o) => touches(o, n))));
      order.push(next);
    }
    const loads = parts.filter(([id, p]) => !(id in group) && supply[pinsOf(p).find((x) => x !== GROUND)] !== id).map(([id]) => id);
    return order.map((set, b) => {
      const ids = new Set(set), cutsHere = [...cuts].filter((n) => touches(set, n));
      for (const id of [...ids]) for (const n of pinsOf(doc.parts[id])) if (supply[n]) ids.add(supply[n]);
      const own = new Set(ids); // supplies reached only through loads set no more than the DC level at a cut point
      for (const id of loads) if (pinsOf(doc.parts[id]).some((n) => cutsHere.includes(n))) {
        ids.add(id);
        for (const n of pinsOf(doc.parts[id])) if (supply[n]) ids.add(supply[n]);
      }
      const gives = cutsHere.filter((n) => order.slice(b + 1).some((o) => touches(o, n)));
      // A tube's grid draws current once it's driven positive, which loads whatever drives it (and makes blocking
      // distortion). That current depends only on the grid and cathode, so a grid fed from a cut point, directly or
      // through a stopper resistor, gets a copy here: the tube's grid alone, with its stopper.
      const stubs = {};
      for (const n of gives) for (const later of order.slice(b + 1)) for (const id of later) {
        const p = doc.parts[id];
        const grids = (x) => [...later].filter((t) => ["triode", "pentode"].includes(doc.parts[t].kind) && doc.parts[t].pins.grid === x && (doc.parts[t].pins.cathode === GROUND || supply[doc.parts[t].pins.cathode]));
        const reach = p.kind === "resistor" && pinsOf(p).includes(n) ? pinsOf(p).find((x) => x !== n) : null;
        const tubes = ["triode", "pentode"].includes(p.kind) && p.pins.grid === n && grids(n).includes(id) ? [id] : reach ? grids(reach) : [];
        if (!tubes.length) continue;
        if (reach) { ids.add(id); for (const x of pinsOf(p)) if (supply[x]) ids.add(supply[x]); }
        for (const t of tubes) {
          const q = doc.parts[t];
          stubs[t + ":grid"] = { kind: "grid", pins: { grid: q.pins.grid, cathode: q.pins.cathode }, model: q.model, tube: t };
          if (supply[q.pins.cathode]) ids.add(supply[q.pins.cathode]);
        }
      }
      // a supply that reaches this block only through loads and stubs sets nothing but the DC level at its cut points
      const level = [...ids].filter((id) => !own.has(id) && Object.values(supply).includes(id));
      return { parts: [...ids], stubs, level, needs: fed.get(set), gives,
               output: [...ids].some((id) => pinsOf(doc.parts[id]).includes(doc.output)) };
    });
  }

  /* An amp run from the wall starts out switched off: its supply takes a second or two to charge, and its coupling
     capacitors longer to settle. To hear it, or watch it, already on, a run starts from its idle state: the amp switched
     on and left with no signal. Working that out from cold takes IDLE_COLD seconds of silence, stepped at IDLE_RATE (no
     sound comes of it, so it needn't be fine); each setting then takes IDLE_MORE seconds more from there. Seconds, because
     a long-tailed phase inverter's grids settle slowly: their 1M resistors return to the tail, which follows them, so
     they act many times bigger. A real amp does the same; its rectifier warming up hides it. Both times are whole numbers
     of the wall's cycles, so every idle state starts at the same point in its wave. tests/test_supply.py checks they're
     long enough. */
  const IDLE_RATE = 12000, IDLE_COLD = 6, IDLE_MORE = 4, idles = new WeakMap();
  const mainsOf = (doc) => Object.values(doc.parts).find((p) => p.kind === "mains");
  const mainsPeriod = (doc, rate) => { // samples per cycle of the wall's wave, if a whole number (1 when there's no wall)
    const m = mainsOf(doc), n = m ? rate / (m.freq || 60) : 1;
    return Number.isInteger(n) ? n : 1;
  };
  const average = (doc, settings, start) => { // each point's voltage averaged over one cycle of the wall's wave
    const net = pieces(doc, settings), n = mainsPeriod(doc, IDLE_RATE), r = run(doc, settings, new Float64Array(n), IDLE_RATE, 1, null, net.names, [], { start });
    return Object.fromEntries(net.names.map((name) => [name, r.watched[name].reduce((s, x) => s + x, 0) / n]));
  };
  /* The settings that can move an amp's resting state. A resistor or a knob with no current through it at rest (a tone
     control, a volume knob, a grid leak) can be any value without changing it, so it's left out: turning one shares the
     idle state already worked out. */
  function restingKey(doc, settings, at) {
    const pins = (p) => (Array.isArray(p.pins) ? p.pins : Object.values(p.pins)), volts = (n) => (n === GROUND ? 0 : at[n] ?? 0);
    const carries = (a, b, ohms) => Math.abs(volts(a) - volts(b)) / ohms > 1e-7; // more than 0.1 µA: the leftover hum is far below that
    const out = {};
    for (const [k, value] of Object.entries(settings || {})) {
      const [id, what] = k.split("."), p = doc.parts[id];
      if (!p) continue;
      const usual = what === "model" ? p.model?.name : what === "track" ? p.value : what ? undefined : p.kind === "pot" ? p.position : p.value;
      if (value === usual || ["capacitor", "inductor", "transformer", "input"].includes(p.kind)) continue;
      const [a, b, c] = pins(p), rest = p.kind === "pot" ? taper(p.taper, p.position) : 0; // the current at rest, through the part as it was then
      if (p.kind === "resistor" && !what && !carries(a, b, Math.min(p.value, value))) continue; // (nor would it at its new value)
      if (p.kind === "pot" && !carries(a, b, Math.max(p.value * rest, 1)) && !carries(b, c, Math.max(p.value * (1 - rest), 1))) continue;
      out[k] = value;
    }
    return JSON.stringify(out);
  }
  const trim = (memo) => { if (memo.size > 14) for (const k of memo.keys()) if (k !== "cold" && k !== "at") { memo.delete(k); break; } }; // the oldest goes first
  function idle(doc, settings) {
    if (!mainsOf(doc)) return null;
    const memo = idles.get(doc) || new Map();
    idles.set(doc, memo);
    const silence = (s) => new Float64Array(Math.round(s * IDLE_RATE));
    if (!memo.has("cold")) memo.set("cold", run(doc, {}, silence(IDLE_COLD), IDLE_RATE, 1, null, [], [], { hold: true }).state);
    if (!memo.has("at")) memo.set("at", average(doc, {}, memo.get("cold"))); // where everything rests, for restingKey
    const key = restingKey(doc, settings, memo.get("at"));
    if (!memo.has(key)) {
      memo.set(key, run(doc, settings, silence(IDLE_MORE), IDLE_RATE, 1, null, [], [], { hold: true, start: memo.get("cold") }).state);
      trim(memo);
    }
    return memo.get(key);
  }

  /* Idle states worked out in one place, for another to use: the lesson page needs one for the numbers it shows, and
     hands it to its workers with each render, so they don't each spend a second or more on the same one. idleFor gives what's
     already known for a setting (null if nothing is; it never works one out), and useIdle takes it in. */
  function idleFor(doc, settings) {
    const memo = idles.get(doc);
    if (!memo?.has("cold") || !memo.has("at")) return null;
    const key = restingKey(doc, settings, memo.get("at"));
    return ["cold", "at", key].filter((k) => memo.has(k)).map((k) => [k, memo.get(k)]);
  }
  const idleKnown = (doc, settings) => { // whether idle() would answer at once
    const memo = idles.get(doc);
    return !mainsOf(doc) || !!(memo?.has("cold") && memo.has("at") && memo.has(restingKey(doc, settings, memo.get("at"))));
  };
  function useIdle(doc, known) {
    const memo = idles.get(doc) || new Map();
    idles.set(doc, memo);
    for (const [k, state] of known) if (!memo.has(k)) memo.set(k, state);
    trim(memo);
  }

  /* The idle state `since` seconds on. An amp at rest stays put, unless it has an oscillator of its own (`free_running:` in
     its circuit.yaml): then a slice of a riff that starts `since` seconds in has to start with the tremolo where it would
     have swung to by then. The amp idles there with no signal, as coarsely as it does to reach idle, so it costs little.
     `since` must be a whole number of the wall's cycles (sliceOf in sound.js sees to it). */
  function later(doc, settings, since) {
    const start = idle(doc, settings);
    if (!start || !doc.free_running || !since) return start;
    return run(doc, settings, new Float64Array(Math.round(since * IDLE_RATE)), IDLE_RATE, 1, null, [], [], { hold: true, start }).state;
  }

  /* Whether a circuit has an oscillator of its own (a tremolo, an amp that motorboats), so it never comes to rest. Lessons
     say so (`free_running:`); a circuit someone drew has to be asked. It's nudged at its input, left alone for a second and
     a half, and has one if some point is still swinging then, no less than it was half a second before. Swings are judged on
     each point's average over a hundredth of a second or so (a cycle of the wall), so the supply's ripple doesn't count, and nor
     does anything too fast to matter to where a slice of a riff starts. */
  function restless(doc, settings) {
    const start = idle(doc, settings), net = pieces(doc, settings), n = mainsOf(doc) ? mainsPeriod(doc, IDLE_RATE) : IDLE_RATE / 100;
    if (!net.N.length) return false; // nothing in it can keep an oscillation going
    const count = Math.floor((1.5 * IDLE_RATE) / n), x = new Float64Array(count * n).fill(0.05, 0, n);
    const { watched } = run(doc, settings, x, IDLE_RATE, 1, null, net.names, [], { start: start || undefined });
    const swing = (w, from, to) => { // how far those averages range between two times, as fractions of the run
      let lo = Infinity, hi = -Infinity;
      for (let c = Math.floor(count * from); c < Math.floor(count * to); c++) {
        let s = 0;
        for (let i = c * n; i < (c + 1) * n; i++) s += w[i];
        lo = Math.min(lo, s / n); hi = Math.max(hi, s / n);
      }
      return hi - lo;
    };
    return net.names.some((p) => { const late = swing(watched[p], 2 / 3, 1); return late > 0.05 && late > 0.7 * swing(watched[p], 1 / 3, 2 / 3); });
  }

  // Who a setting belongs to: "V1.model" and "VOL.track" are V1's and VOL's
  const settingOwner = (key) => key.split(".")[0];

  /* Play a signal through a circuit that may be split into blocks (see blocks). `cache` (a Map) keeps each block's
     result between calls, under the riff's name (`tag`), the settings of its own parts, and the key of whatever fed
     it, so turning a knob in the power amp leaves the preamp's work alone. Without a split it's just run. `since`: how
     many seconds into the riff the input starts (see later). */
  function play(doc, settings, input, rate, over, resample, cache = null, tag = "", watch = [], since = 0) {
    if (!doc.split?.length) return run(doc, settings, input, rate, over, resample, watch, [], { start: later(doc, settings, since) }); // an amp run from the wall plays already on
    const plan = (doc._blocks ??= blocks(doc)), done = {};
    const stubsNow = (b) => Object.fromEntries(Object.entries(b.stubs).map(([id, g]) => { // with any tube swapped in its socket
      const swap = settings?.[g.tube + ".model"], kind = doc.parts[g.tube].kind;
      return [id, { ...g, model: (swap && doc.tubes?.[kind]?.[swap]) || g.model }];
    }));
    const subDoc = (b, extra = {}) => ({ ...doc, split: undefined, _blocks: undefined, parts: { ...Object.fromEntries(b.parts.map((id) => [id, doc.parts[id]])), ...stubsNow(b), ...extra }, output: b.output ? doc.output : b.gives[0] });
    const owned = (b, ids) => Object.fromEntries(Object.entries(settings || {}).filter(([k]) => ids.includes(settingOwner(k))));
    let result = null, withinRails = true;
    for (const b of plan) {
      const ids = [...b.parts, ...Object.values(b.stubs).map((g) => g.tube)];
      const all = owned(b, ids), mine = owned(b, ids.filter((id) => !b.level.includes(id))); // the signal doesn't depend on `level` supplies
      const drives = Object.fromEntries(b.needs.map((n) => [n, done[n]]));
      const key = [tag, JSON.stringify(mine), ...b.needs.map((n) => `${done[n].key}@${done[n].rest}`)].join("|"); // where a cut point rests matters too
      let r = cache?.get(key);
      if (!r) {
        // each cut point this block is fed through: where the earlier block holds it at rest, plus how it moves from there
        const extra = Object.fromEntries(b.needs.map((n) => ["drive:" + n, { kind: "drive", pins: [n, GROUND], samples: Float32Array.from(drives[n].swing, (x) => x + drives[n].rest), rest: drives[n].rest }]));
        const sub = subDoc(b, extra);
        r = run(sub, all, input, rate, over, resample, b.output ? watch.filter((w) => b.parts.some((id) => pinsOf(doc.parts[id]).includes(w))) : [], b.gives);
        if (b.gives.length) { // what the next block needs: the swing at each cut point, which no `level` supply changes
          const at = operating(sub, all);
          r.swing = Object.fromEntries(b.gives.map((n) => [n, Float32Array.from(r.kept[n], (x) => x - at[n])]));
          delete r.kept;
        }
        if (cache) { cache.set(key, r); while (cache.size > 4) cache.delete(cache.keys().next().value); }
      } else { cache.delete(key); cache.set(key, r); } // most recently used last
      if (b.gives.length) {
        const at = operating(subDoc(b, Object.fromEntries(b.needs.map((n) => ["drive:" + n, { kind: "source", pins: [n, GROUND], value: drives[n].rest }]))), all); // with the settings now
        for (const n of b.gives) done[n] = { swing: r.swing[n], rest: at[n], key };
      }
      withinRails &&= r.withinRails;
      if (b.output) result = r;
    }
    return { ...result, withinRails };
  }
  const pinsOf = (p) => (Array.isArray(p.pins) ? p.pins : Object.values(p.pins));

  const api = { ready, restless, pieces, response, run, running, play, blocks, idle, idleFor, idleKnown, useIdle, mainsPeriod, operating, later, taper, untaper, useKernel, GROUND };
  if (typeof module !== "undefined") module.exports = api; else root.Circuit = api;
})(typeof self !== "undefined" ? self : this);
