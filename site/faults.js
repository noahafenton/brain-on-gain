/* Breaking a part, the ways parts really fail, for the repair bench. The drawing keeps showing the
   good part; only the circuit the solver runs is broken, so you have to find it by measuring.

   A fault is { part, fault } with fault one of:
     open      the part no longer conducts: a cracked resistor, a dried-out or broken capacitor,
               a transistor with a blown junction, a dead op amp
     short     the part conducts straight through: a punctured capacitor, a transistor shorted
               collector to emitter (its two junctions are still there, so the diode test still finds them)
     value     the wrong value was fitted (a misread colour band): `value` says what's there instead
     low       a tired battery: `value` is what it still gives                                    */
(function (root) {
  const OPEN = 1e9, SHORT = 0.1; // ohms: far bigger, and far smaller, than anything around them

  function apply(parts, f) {
    const out = { ...parts }, p = parts[f.part];
    if (!p) throw Error(`there's no ${f.part} to break`);
    const k = p.kind;
    if (f.fault === "open") {
      if (k === "resistor" || k === "pot") out[f.part] = { ...p, value: OPEN };
      else if (k === "capacitor") out[f.part] = { ...p, value: 1e-18 };
      else if (k === "transistor" || k === "diode" || k === "opamp") delete out[f.part]; // an op amp: a dead chip
      else throw Error(`a ${k} can't go open here`);
    } else if (f.fault === "short") {
      if (k === "capacitor" || k === "diode") out[f.part] = { kind: "resistor", name: p.name, value: SHORT, pins: p.pins };
      else if (k === "transistor") out[f.part + ".short"] = { kind: "resistor", name: p.name, value: SHORT, pins: [p.pins.collector, p.pins.emitter] };
      else throw Error(`a ${k} can't short here`);
    } else if (f.fault === "value" || f.fault === "low") {
      if (!(f.value > 0)) throw Error(`${f.part} needs the value it has instead`);
      if (f.fault === "low" && k !== "battery") throw Error("only a battery runs low");
      out[f.part] = { ...p, value: f.value };
    } else throw Error(`${f.fault} isn't a kind of fault`);
    return out;
  }

  const api = { apply, KINDS: ["open", "short", "value", "low"] };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Faults = api;
})(typeof self !== "undefined" ? self : this);
