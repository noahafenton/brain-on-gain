/* Breaking a part, the ways parts really fail, for the repair bench. The drawing keeps showing the
   good part; only the circuit the solver runs is broken, so you have to find it by measuring.

   A fault is { part, fault } with fault one of:
     open      the part no longer conducts: a cracked resistor, a dried-out or broken capacitor,
               a transistor with a blown junction, a dead op amp
     short     the part conducts straight through: a punctured capacitor, a transistor shorted
               collector to emitter (its two junctions are still there, so the diode test still finds them)
     value     the wrong value was fitted (a misread colour band): `value` says what's there instead
     low       a tired battery, or a bias supply that has failed: `value` is what it still gives
     leaky     a capacitor that lets some DC through: `value` is its leakage, in ohms
     weak      a worn tube: it passes `value` times the current it should (0.4, say)
   An open tube is a dead one (no heater, or no emission). An open transformer has one winding broken,
   named by `winding`. The last few are for comparing a real amp's readings (site/diagnose.js). */
(function (root) {
  const OPEN = 1e9, SHORT = 0.1; // ohms: far bigger, and far smaller, than anything around them

  function apply(parts, f) {
    const out = { ...parts }, p = parts[f.part];
    if (!p) throw Error(`there's no ${f.part} to break`);
    const k = p.kind;
    if (f.fault === "open") {
      if (k === "resistor" || k === "pot") out[f.part] = { ...p, value: OPEN };
      else if (k === "capacitor") out[f.part] = { ...p, value: 1e-18 };
      else if (["transistor", "diode", "opamp", "triode", "pentode", "rectifier"].includes(k)) delete out[f.part]; // an op amp: a dead chip
      else if (k === "transformer") { // one winding broken: its start comes away from the circuit
        const w = (p.windings || Object.keys(p.model.windings)).indexOf(f.winding);
        if (w < 0) throw Error(`${f.part} has no ${f.winding} winding`);
        const loose = `${f.part}.broken`, pins = [...p.pins];
        out[`${f.part}.break`] = { kind: "resistor", name: p.name, value: OPEN, pins: [pins[2 * w], loose] };
        pins[2 * w] = loose;
        out[f.part] = { ...p, pins };
      }
      else throw Error(`a ${k} can't go open here`);
    } else if (f.fault === "short") {
      if (k === "capacitor" || k === "diode") out[f.part] = { kind: "resistor", name: p.name, value: SHORT, pins: p.pins };
      else if (k === "transistor") out[f.part + ".short"] = { kind: "resistor", name: p.name, value: SHORT, pins: [p.pins.collector, p.pins.emitter] };
      else throw Error(`a ${k} can't short here`);
    } else if (f.fault === "value" || f.fault === "low") {
      if (f.fault === "low" && k !== "battery" && k !== "source") throw Error("only a battery or a fixed supply runs low");
      if (!(f.value > 0) && !(k === "source" && Number.isFinite(f.value))) throw Error(`${f.part} needs the value it has instead`);
      out[f.part] = { ...p, value: f.value };
    } else if (f.fault === "leaky") {
      if (k !== "capacitor" || !(f.value > 0)) throw Error("only a capacitor leaks, and it needs its leakage in ohms");
      out[f.part + ".leak"] = { kind: "resistor", name: p.name, value: f.value, pins: p.pins };
    } else if (f.fault === "weak") {
      if (!(k === "triode" || k === "pentode") || !(f.value > 0)) throw Error("only a tube wears out, and it needs how much is left");
      const m = p.model;
      out[f.part] = { ...p, model: { ...m, kg1: m.kg1 / f.value, ...(m.kg2 ? { kg2: m.kg2 / f.value } : {}) } };
    } else throw Error(`${f.fault} isn't a kind of fault`);
    return out;
  }

  const api = { apply, KINDS: ["open", "short", "value", "low", "leaky", "weak"] };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Faults = api;
})(typeof self !== "undefined" ? self : this);
