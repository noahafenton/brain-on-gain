/* Where each pin of a part is: on the drawing, and on the real part in your hand. Shared by the
   lessons and the editor. A part's `pinout` comes from the catalog (engine/catalog.py pinout()):
   the package, which numbered pin each circuit pin is, and what the other pins are. */
(function (root) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const Y = "var(--mark)", L = "var(--draw)", DIM = "var(--soft)", SOFT = "var(--soft)";

  // What each pin does, where it is on the drawing, and a short tag for the picture of the part.
  const ROLES = {
    transistor: {
      base: { tag: "B", name: "Base", where: "the lead on the left, into the flat bar", what: "The control. A small current into the base lets a much bigger one flow between the other two legs." },
      collector: { tag: "C", name: "Collector", where: "the lead at the top", what: "The big current comes in here in an NPN transistor (and leaves here in a PNP one)." },
      emitter: { tag: "E", name: "Emitter", where: "the lead at the bottom, with the arrow", what: "The big current leaves here. The arrow points the way it flows." },
    },
    opamp: {
      minus: { tag: "−", name: "Inverting input (−)", where: "the input marked − on the left", what: "The op amp drives its output to make this input match the + input. Feedback from the output comes back here." },
      plus: { tag: "+", name: "Non-inverting input (+)", where: "the input marked + on the left", what: "The signal usually goes in here." },
      out: { tag: "out", name: "Output", where: "the point of the triangle", what: "The amplified signal comes out here." },
      power: { tag: "V+", name: "Power (V+)", where: "not drawn: it joins the label named on the part, usually +9 V", what: "Powers the chip. Schematics often leave it off to keep the drawing clear." },
    },
    triode: {
      plate: { tag: "P", name: "Plate (anode)", where: "the lead at the top", what: "Collects the electrons. It's fed from the high-voltage supply through the plate resistor, and the amplified signal comes from here." },
      grid: { tag: "G", name: "Grid", where: "the dashed line, lead on the left", what: "A fine wire mesh between cathode and plate. A few volts here swing the plate current a lot: this is where the signal goes in." },
      cathode: { tag: "K", name: "Cathode", where: "the lead at the bottom", what: "Heated until it gives off electrons. Its voltage, a little above the grid's, sets the tube's bias." },
    },
    pentode: {
      plate: { tag: "P", name: "Plate (anode)", where: "the lead at the top", what: "Collects the electrons, and drives the output transformer in a power amp." },
      screen: { tag: "G2", name: "Screen grid (grid 2)", where: "the lead on the right", what: "Held at a steady high voltage. It pulls electrons past the control grid, so the plate current hardly depends on the plate's own voltage." },
      grid: { tag: "G1", name: "Control grid (grid 1)", where: "the lead on the left", what: "Where the signal goes in. A few volts here swing the plate current a lot." },
      cathode: { tag: "K", name: "Cathode", where: "the lead at the bottom", what: "Heated until it gives off electrons." },
    },
    rectifier: {
      plate1: { tag: "P", name: "Plate (one of two)", where: "the lead on the left", what: "Takes one end of the power transformer's high-voltage winding. Current flows in here only while this end is the higher one." },
      plate2: { tag: "P", name: "Plate (the other)", where: "the lead on the right", what: "Takes the other end of the winding, so the two plates take turns: one on each half of the wall's wave." },
      cathode: { tag: "K", name: "Cathode", where: "the lead at the bottom", what: "Where the rectified current comes out: the supply's first and highest voltage, B+." },
    },
    pot: {
      0: { tag: "end", name: "One end of the track", where: "the end of the zigzag the wiper moves away from as you turn it up", what: "The resistance from here to the wiper grows as you turn the knob up." },
      1: { tag: "wiper", name: "Wiper", where: "the arrow", what: "Slides along the track as you turn the knob." },
      2: { tag: "end", name: "Other end of the track", where: "the end of the zigzag the wiper moves towards as you turn it up", what: "Turning the knob clockwise moves the wiper towards this end." },
    },
  };

  // The numbered pins a circuit pin comes out on, for one half of a twin part (unit 1 or 2).
  function numbers(pinout, pin, unit = 1) {
    const n = pinout.pins[pin];
    if (n == null) return [];
    if (!Array.isArray(n)) return [n];
    return pinout.channels === 2 ? [n[Math.min(Math.max(unit, 1), 2) - 1]] : n;
  }
  const pinNames = (kind, pinout) => (kind === "pot" ? [0, 1, 2] : Object.keys(pinout.pins));

  // ---- a picture of the part, as you'd hold it ----
  function layout(shape) { // [x, y, label side] for pin 1, 2, …, and the drawing of the body
    const pts = [], c = [110, 78];
    const around = (count, start, step, r) => { for (let k = 0; k < count; k++) { const a = (start + step * k) * Math.PI / 180; pts.push([c[0] + r * Math.sin(a), c[1] - r * Math.cos(a), a]); } };
    let body = "";
    if (shape === "to92") {
      body = `<path d="M70 20H150V62Q150 78 134 78H86Q70 78 70 62Z" fill="var(--tint)" stroke="${L}" stroke-width="2"/>` + `<text x="110" y="52" fill="${DIM}" text-anchor="middle" font-size="11">flat face</text>`;
      for (const x of [85, 110, 135]) { pts.push([x, 120, null]); body += `<path d="M${x} 78V118" stroke="${L}" stroke-width="3"/>`; }
    } else if (shape === "pot") {
      body = `<rect x="62" y="14" width="96" height="70" rx="12" fill="var(--tint)" stroke="${L}" stroke-width="2"/><circle cx="110" cy="49" r="16" fill="none" stroke="${L}" stroke-width="2"/>` +
        `<path d="M110 33V43" stroke="${L}" stroke-width="2"/><path d="M134 30A30 30 0 0 1 140 58" fill="none" stroke="${SOFT}" stroke-width="1.5"/><path d="M140 58l-5 -6h9z" fill="${SOFT}"/>`;
      for (const x of [80, 110, 140]) { pts.push([x, 120, null]); body += `<path d="M${x} 84V118" stroke="${L}" stroke-width="3"/>`; }
    } else if (shape === "dip8") {
      body = `<rect x="80" y="14" width="60" height="112" rx="4" fill="var(--tint)" stroke="${L}" stroke-width="2"/><path d="M102 14A8 8 0 0 0 118 14" fill="none" stroke="${L}" stroke-width="2"/><circle cx="91" cy="26" r="3" fill="${L}"/>`;
      for (let k = 0; k < 4; k++) pts.push([70, 32 + 26 * k, "end"]);
      for (let k = 3; k >= 0; k--) pts.push([150, 32 + 26 * k, "start"]);
      for (const [x, y] of pts) body += `<path d="M${x < 110 ? 80 : 140} ${y}H${x < 110 ? 72 : 148}" stroke="${L}" stroke-width="3"/>`;
    } else {
      const r = 44;
      body = `<circle cx="${c[0]}" cy="${c[1]}" r="${r + 16}" fill="var(--tint)" stroke="${L}" stroke-width="2"/>`;
      if (shape === "noval") around(9, 36, 36, r);
      if (shape === "octal") { around(8, 22.5, 45, r); body += `<circle cx="${c[0]}" cy="${c[1]}" r="17" fill="none" stroke="${L}" stroke-width="2"/><rect x="${c[0] - 4}" y="${c[1] - 19}" width="8" height="9" fill="${L}"/>`; }
      if (shape === "ux4") around(4, -45, 90, r);
      if (shape === "noval") body += `<text x="${c[0]}" y="${c[1] - r + 2}" fill="${DIM}" text-anchor="middle" font-size="10">gap</text>`;
    }
    return { pts, body, round: !["to92", "pot", "dip8"].includes(shape) };
  }

  // SVG of the package with this part's pins lit and tagged (P, G, K…), the rest dimmed.
  function figure(kind, pinout, unit = 1) {
    const shape = pinout.package.shape, { pts, body, round } = layout(shape), roles = ROLES[kind] || {}, lit = {};
    for (const pin of pinNames(kind, pinout)) for (const n of numbers(pinout, pin, unit)) lit[n] = roles[pin]?.tag ?? pin;
    let s = body;
    pts.forEach(([x, y, a], i) => {
      const n = i + 1, on = n in lit, thick = shape === "ux4" && (n === 1 || n === 4), col = on ? Y : DIM;
      if (round) s += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${thick ? 7 : 5}" fill="${on ? Y : "transparent"}" stroke="${col}" stroke-width="2"/>`;
      else s += `<circle cx="${x}" cy="${y}" r="3.5" fill="${col}"/>`;
      if (round) { // the number just inside, the tag outside
        const ix = 110 + (x - 110) * 0.66, iy = 78 + (y - 78) * 0.66, ox = 110 + (x - 110) * 1.55, oy = 78 + (y - 78) * 1.55;
        s += `<text x="${ix.toFixed(1)}" y="${(iy + 4).toFixed(1)}" fill="${on ? L : DIM}" text-anchor="middle" font-size="11">${n}</text>`;
        if (on) s += `<text x="${ox.toFixed(1)}" y="${(oy + 5).toFixed(1)}" fill="${Y}" text-anchor="middle" font-size="13" font-weight="bold">${esc(lit[n])}</text>`;
      } else if (a) { // DIP: number beside the pin, tag beyond it
        const dx = a === "end" ? -12 : 12;
        s += `<text x="${x + dx}" y="${y + 4}" fill="${on ? L : DIM}" text-anchor="${a}" font-size="11">${n}</text>`;
        if (on) s += `<text x="${x + dx * 2.6}" y="${y + 5}" fill="${Y}" text-anchor="${a}" font-size="13" font-weight="bold">${esc(lit[n])}</text>`;
      } else { // legs in a row: number under the leg, tag under that
        s += `<text x="${x}" y="${y + 16}" fill="${on ? L : DIM}" text-anchor="middle" font-size="11">${n}</text>`;
        if (on) s += `<text x="${x}" y="${y + 32}" fill="${Y}" text-anchor="middle" font-size="13" font-weight="bold">${esc(lit[n])}</text>`;
      }
    });
    const h = round ? 160 : shape === "dip8" ? 140 : 160;
    return `<svg class="package" viewBox="-30 0 280 ${h}" role="img" aria-label="${esc(pinout.package.name)}, ${esc(pinout.package.view)}">${s}</svg>`;
  }

  // The whole explanation, folded away under "Which leg is which": the picture, how to hold it, then each pin: number, name, where it is on
  // the drawing, and what it does. `part` is a circuit part (kind, pinout, model); unit is the half
  // of a twin part this drawing uses.
  function explain(part, unit = 1, open = false) {
    const pinout = part.pinout;
    if (!pinout) return "";
    const top = `<details class="pins"${open ? " open" : ""}><summary>Which leg is which</summary>`;
    if (!pinout.package) return `${top}<p class="small">${esc(pinout.note)}</p></details>`;
    const kind = part.kind, roles = ROLES[kind] || {}, twin = pinout.channels === 2;
    let h = `${top}${figure(kind, pinout, unit)}<p class="small"><b>${esc(pinout.package.name)}</b>, seen ${esc(lower(pinout.package.view))}</p>`;
    if (twin) {
      const other = pinNames(kind, pinout).flatMap((p) => numbers(pinout, p, unit === 2 ? 1 : 2)).filter((n) => !pinNames(kind, pinout).some((q) => numbers(pinout, q, unit).includes(n)));
      h += `<p class="small">There are two of these in one ${kind === "opamp" ? "chip" : "bottle"}. This drawing uses the ${unit === 2 ? "second" : "first"} half. The other half is on pins ${list(other.sort((a, b) => a - b))}.</p>`;
    }
    h += `<ul class="pinlist">`;
    for (const pin of pinNames(kind, pinout)) {
      const r = roles[pin] || { name: pin, where: "", what: "" }, ns = numbers(pinout, pin, unit), shared = twin && !Array.isArray(pinout.pins[pin]);
      let what = r.what;
      if (kind === "transistor" && part.model?.type === "pnp" && pin !== "base") what = pin === "collector" ? "The big current leaves here in a PNP transistor." : "The big current comes in here. The arrow points the way it flows.";
      h += `<li><b>${ns.length > 1 ? "Pins" : "Pin"} ${list(ns)}: ${esc(r.name)}</b>${shared ? " (both halves share it)" : ""}. ${r.where ? `On the drawing, ${esc(r.where)}. ` : ""}${esc(what)}</li>`;
    }
    for (const [n, what] of Object.entries(pinout.other || {})) h += `<li class="dim"><b>Pin ${esc(n)}</b>: ${esc(what)}</li>`;
    h += `</ul>`;
    if (pinout.note) h += `<p class="small"><b>Check:</b> ${esc(pinout.note)}</p>`;
    return h + `</details>`;
  }
  const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);
  const list = (ns) => (ns.length < 2 ? String(ns[0] ?? "") : ns.slice(0, -1).join(", ") + " and " + ns.at(-1));

  // The pin numbers to print beside a symbol's leads: { pinName: "6" } (or "1, 4"), or null.
  function labels(part, unit = 1) {
    if (!part.pinout?.pins) return null;
    const out = {};
    for (const pin of Object.keys(part.pinout.pins)) out[pin] = numbers(part.pinout, pin, unit).join(", ");
    return out;
  }

  const api = { ROLES, numbers, figure, explain, labels };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Pins = api;
})(typeof self !== "undefined" ? self : this);
