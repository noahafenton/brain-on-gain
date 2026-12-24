/* A multimeter, for any circuit in the solver's format (site/circuit.js). It has no page or
   drawing of its own: the editor, the repair benches, and anything built later on the same solver
   use it the same way. Measurements behave like a real meter's, including in-circuit:

     volts      DC volts at a point, black lead on ground, power on, no signal
     ohms       resistance between two points, power off. The meter pushes a little current
                (0.5 V through 10 kΩ, like most meters' resistance setting), so other parts in
                parallel change the reading, and silicon junctions mostly stay out of it.
     continuity the same, and it beeps below 50 Ω
     diode      the diode setting: about 1 mA forced from the red lead to the black, showing the
                voltage it takes (a silicon junction reads around 0.5 to 0.7 V, a short 0, open OL)

   Power off means: batteries and reference sources out, the guitar unplugged, op amps reduced to
   what an unpowered chip looks like between its inputs, and any part the meter can't see into
   left open (a cold tube would be). Every point also leaks to ground through 1 TΩ, so nothing
   floats. tests/test_meter.py holds the readings to ngspice and to arithmetic. */
(function (root) {
  const C = root.Circuit || (typeof require !== "undefined" ? require("./circuit.js") : null);
  const OHMMETER = { volts: 0.5, ohms: 10e3 }, DIODE = { volts: 3, ohms: 3e3 }; // open-circuit voltage, internal resistance
  const OVER = { ohms: 40e6, diode: 2 }, BEEP = 50, LEAK = 1e12, GND = "gnd";
  const PASSIVE = new Set(["resistor", "capacitor", "inductor", "pot", "diode", "transistor", "transformer"]); // a transformer's windings read as the resistance of their wire
  const POWER = new Set(["battery", "source", "input"]);

  function points(parts) {
    const out = new Set();
    for (const p of Object.values(parts)) for (const n of Array.isArray(p.pins) ? p.pins : Object.values(p.pins)) out.add(n);
    return out;
  }

  // The circuit with the power off, as a meter on the bench sees it.
  function unpowered(doc) {
    const parts = {};
    for (const [id, p] of Object.entries(doc.parts)) {
      if (POWER.has(p.kind)) continue;
      if (p.kind === "opamp") { if (p.model?.rin) parts[id + ".in"] = { kind: "resistor", value: p.model.rin, pins: [p.pins.plus, p.pins.minus] }; continue; }
      if (PASSIVE.has(p.kind)) parts[id] = p;
    }
    let k = 0;
    for (const n of points(doc.parts)) if (n !== GND) parts[`leak.${k++}`] = { kind: "resistor", value: LEAK, pins: [n, GND] };
    return { ...doc, parts };
  }

  // Connect a meter (open-circuit voltage behind an internal resistance) from red to black, power
  // off, and return the voltage between the leads.
  function across(doc, settings, red, black, meter) {
    const off = unpowered(doc);
    off.parts["meter.battery"] = { kind: "battery", value: meter.volts, pins: ["meter.v", black] };
    off.parts["meter.inside"] = { kind: "resistor", value: meter.ohms, pins: ["meter.v", red] };
    const op = C.operating(off, settings || {}), at = (n) => (n === GND ? 0 : op[n]);
    return at(red) - at(black);
  }

  const known = (doc, n) => n === GND || points(doc.parts).has(n);

  const api = {
    volts(doc, settings, point) { // power on, black lead on ground
      if (!known(doc, point)) return null;
      return point === GND ? 0 : C.operating(doc, settings || {})[point];
    },
    ohms(doc, settings, red, black) { // Infinity reads as OL
      if (!known(doc, red) || !known(doc, black)) return null;
      if (red === black) return 0;
      const v = across(doc, settings, red, black, OHMMETER), left = OHMMETER.volts - v;
      if (left <= 0) return Infinity;
      const r = (OHMMETER.ohms * v) / left;
      return r > OVER.ohms ? Infinity : Math.max(r, 0);
    },
    continuity(doc, settings, red, black) {
      const r = api.ohms(doc, settings, red, black);
      return r === null ? null : r < BEEP;
    },
    diode(doc, settings, red, black) { // volts across a forward-driven junction; Infinity reads as OL
      if (!known(doc, red) || !known(doc, black)) return null;
      if (red === black) return 0;
      const v = across(doc, settings, red, black, DIODE);
      return v > OVER.diode ? Infinity : v;
    },
    // What a meter's display shows: three or four figures, and OL past its range.
    show(mode, x) {
      if (x === null || x === undefined || Number.isNaN(x)) return "–";
      if (mode === "continuity") return x ? "beep" : "no beep";
      if (x === Infinity) return "OL";
      const fig = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
      if (mode === "ohms") return x >= 1e6 ? `${fig(x / 1e6)} MΩ` : x >= 1e3 ? `${fig(x / 1e3)} kΩ` : `${fig(x)} Ω`;
      if (mode === "volts" && Math.abs(x) < 0.0005) return "0.00 V"; // a meter shows microvolts as nothing
      if (mode === "volts" && Math.abs(x) < 0.1) return `${Math.round(x * 1000)} mV`;
      return `${x.toFixed(mode === "diode" ? 3 : 2)} V`;
    },
    unpowered,
    SETTINGS: { ohmmeter: OHMMETER, diode: DIODE, over: OVER, beep: BEEP, leak: LEAK },
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Meter = api;
})(typeof self !== "undefined" ? self : this);
