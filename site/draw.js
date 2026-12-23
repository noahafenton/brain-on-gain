/* Draws a schematic as SVG from a drawing (a lesson's `drawing:`, or an editor design) and its
   parts. Shared by the lessons and the editor, so a circuit looks the same in both. */
(function (root) {
  const L = "var(--draw)", Y = "var(--mark)", SOFT = "var(--soft)"; // the palette is in style.css
  const ln = (d, c = L, w = 2.5, x = "") => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round" ${x}/>`;
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const tx = (x, y, s, c = L, a = "middle", z = 14) => `<text x="${x}" y="${y}" fill="${c}" text-anchor="${a}" font-size="${z}">${s}</text>`;
  const taper = (kind, pos) => root.Circuit.taper(kind, pos);

  function symbol(kind, a, b, c) { // a part drawn between points a and b
    const [x1, y1] = a, [x2, y2] = b, len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len, nx = -uy, ny = ux;
    const pt = (t, s = 0) => `${(x1 + ux * t + nx * s).toFixed(1)} ${(y1 + uy * t + ny * s).toFixed(1)}`;
    const mid = len / 2;
    if (kind === "resistor" || kind === "pot") {
      const body = kind === "pot" ? len : Math.min(60, len * 0.8), s0 = mid - body / 2, seg = body / 6;
      let d = `M${pt(0)}L${pt(s0)}L${pt(s0 + seg / 2, -10)}`;
      for (let i = 1; i < 6; i++) d += `L${pt(s0 + seg / 2 + seg * i, i % 2 ? 10 : -10)}`;
      return ln(d + `L${pt(s0 + body)}L${pt(len)}`, c);
    }
    if (kind === "capacitor") return ln(`M${pt(0)}L${pt(mid - 5)}M${pt(len)}L${pt(mid + 5)}`, c) + ln(`M${pt(mid - 5, -16)}L${pt(mid - 5, 16)}M${pt(mid + 5, -16)}L${pt(mid + 5, 16)}`, c, 3);
    if (kind === "inductor") {
      const body = Math.min(64, len * 0.85), s0 = mid - body / 2, r = body / 8;
      let d = `M${pt(0)}L${pt(s0)}`;
      for (let i = 0; i < 4; i++) d += `A${r} ${r} 0 0 ${ux + uy > 0 ? 1 : 0} ${pt(s0 + 2 * r * (i + 1))}`;
      return ln(d + `L${pt(len)}`, c);
    }
    if (kind === "input" || kind === "mains" || kind === "source" || kind === "battery") { // the wall socket is a sine source too
      const r = 20;
      return ln(`M${pt(0)}L${pt(mid - r)}M${pt(mid + r)}L${pt(len)}`, c) + `<circle cx="${pt(mid).split(" ")[0]}" cy="${pt(mid).split(" ")[1]}" r="${r}" fill="none" stroke="${c}" stroke-width="2.5"/>` +
        (kind === "input" || kind === "mains" ? ln(`M${pt(mid, -11)}C${pt(mid - 12, -5)} ${pt(mid - 12, 5)} ${pt(mid, 0)}S${pt(mid + 12, 5)} ${pt(mid, 11)}`, c, 2) : tx(+pt(mid).split(" ")[0], +pt(mid).split(" ")[1] + 5, "+", c));
    }
    if (kind === "diode") return ln(`M${pt(0)}L${pt(len)}`, c) + `<path d="M${pt(mid - 9, -11)}L${pt(mid - 9, 11)}L${pt(mid + 9)}Z" fill="${c}"/>` + ln(`M${pt(mid + 9, -12)}L${pt(mid + 9, 12)}`, c, 3);
    return ln(`M${pt(0)}L${pt(len)}`, c);
  }

  /* drawing: wires, dots, grounds, labels, text, boxes and parts (where each part sits).
     parts: the circuit's parts (kind, name, taper, model). Options:
       values     the current settings (a pot's id gives its knob position)
       hot        a Set of part ids to draw highlighted
       valueText  (pid) => the value printed under a part
       between    SVG to put above the wiring but under the parts (the editor's hit areas)
     Wires, labels and grounds carry data-wire / data-label / data-ground with their index. */
  // Where each winding of a transformer sits, drawn at g.at: the first g.left windings (1 unless it says)
  // on the left of the core, the rest on the right, each a coil 60 tall. Windings that meet (one's end is
  // the next one's start, a centre tap) stack end to end; others leave a gap. Same in draw.js and schematic.js.
  function windings(part, g) {
    const n = part.pins.length / 2, left = g.left ?? 1, out = [];
    for (const side of [0, 1]) {
      const ids = [...Array(n).keys()].filter((w) => (w < left) === !side), meets = (i) => i && part.pins[2 * ids[i - 1] + 1] === part.pins[2 * ids[i]];
      let total = 0;
      ids.forEach((w, i) => { total += (i && !meets(i) ? 20 : 0) + 60; });
      let y = g.at[1] - total / 2;
      ids.forEach((w, i) => { if (i && !meets(i)) y += 20; out[w] = { side, x: g.at[0] + (side ? 40 : -40), top: y, bottom: y + 60 }; y += 60; });
    }
    return out;
  }

  function circuit(d, parts, { values = {}, hot = new Set(), valueText = () => "", between = "" } = {}) {
    const col = (pid) => (hot.has(pid) ? Y : L);
    let s = "";
    for (const [x1, y1, x2, y2, label] of d.boxes || []) s += `<rect x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" rx="10" fill="none" stroke="var(--outline)" stroke-dasharray="5 5"/>` + tx(x1 + 8, y1 - 6, esc(label), SOFT, "start", 12);
    (d.wires || []).forEach((w, i) => { let p = `M${w[0]} ${w[1]}`; for (let k = 2; k < w.length; k += 2) p += `L${w[k]} ${w[k + 1]}`; s += ln(p, L, 2.5, `data-wire="${i}"`); });
    for (const [x, y] of d.dots || []) s += `<circle cx="${x}" cy="${y}" r="4" fill="${L}"/>`;
    (d.grounds || []).forEach(([x, y], i) => { s += ln(`M${x} ${y}v6M${x - 14} ${y + 6}h28M${x - 9} ${y + 12}h18M${x - 4} ${y + 18}h8`, L, 2.5, `data-ground="${i}"`); });
    for (const [x, y, t, a] of d.text || []) s += tx(x, y, esc(t), SOFT, a || "start", 13);
    // Net labels: text that connects. Every label with the same text is the same point in the circuit.
    (d.labels || []).forEach(([x, y, t, a = "start"], i) => {
      const [lx, ly, anchor] = { start: [x + 7, y + 5, "start"], end: [x - 7, y + 5, "end"], above: [x, y - 9, "middle"], below: [x, y + 19, "middle"] }[a];
      s += `<g data-label="${i}"><circle cx="${x}" cy="${y}" r="2.5" fill="${SOFT}"/>` + tx(lx, ly, esc(t), SOFT, anchor, 13) + `</g>`;
    });
    s += between;
    for (const [pid, g] of Object.entries(d.parts || {})) {
      const p = parts[pid], c = col(pid);
      if (!p) continue;
      const short = esc(g.short ?? ""), val = esc(valueText(pid) ?? ""), aria = esc(p.name || pid);
      if (p.kind === "transistor") { // centre at g.at: base to the left, collector up, emitter down
        const [x, y] = g.at, pnp = p.model?.type === "pnp", arrow = pnp ? `M${x + 2} ${y + 13}l3 -12l7 9z` : `M${x + 20} ${y + 50}l-10 -3l5 -8z`;
        let body = `<circle cx="${x + 4}" cy="${y}" r="27" fill="transparent" stroke="${c}" stroke-width="2"/>` +
          ln(`M${x - 30} ${y}H${x - 8}M${x - 8} ${y - 16}V${y + 16}`, c, 3) +
          ln(`M${x - 8} ${y - 8}L${x + 20} ${y - 30}V${y - 50}M${x - 8} ${y + 8}L${x + 20} ${y + 30}V${y + 50}`, c) + `<path d="${arrow}" fill="${c}"/>`;
        const [dx, dy, anchor] = g.label || [38, 0, "start"];
        body += tx(x + dx, y + dy - 4, short, c, anchor, 14) + tx(x + dx, y + dy + 13, val, c, anchor, 13);
        s += `<g class="part" data-id="${pid}" tabindex="0" role="button" aria-label="${aria}">${body}</g>`;
        continue;
      }
      if (p.kind === "transformer") { // windings either side of the core, a dot at each winding's start
        const ws = windings(p, g), x = g.at[0], tops = ws.map((w) => w.top), bottoms = ws.map((w) => w.bottom);
        let body = `<rect x="${x - 26}" y="${Math.min(...tops)}" width="52" height="${Math.max(...bottoms) - Math.min(...tops)}" fill="transparent"/>` + // something to tap
          ln(`M${x - 4} ${Math.min(...tops)}V${Math.max(...bottoms)}M${x + 4} ${Math.min(...tops)}V${Math.max(...bottoms)}`, c, 2.5);
        ws.forEach((w, k) => {
          const xc = x + (w.side ? 14 : -14), out = w.side ? 1 : -1, r = 7.5;
          let d = `M${w.x} ${w.top}H${xc}`;
          for (let i = 0; i < 4; i++) d += `A${r} ${r} 0 0 ${w.side ? 1 : 0} ${xc} ${w.top + 2 * r * (i + 1)}`;
          body += ln(d + `H${w.x}`, c) + `<circle cx="${xc + out * 12}" cy="${w.top + 7}" r="2.5" fill="${c}"/>`;
          if (g.tags?.[k]) body += tx(w.x + out * 6, (w.top + w.bottom) / 2 + 4, esc(g.tags[k]), SOFT, w.side ? "start" : "end", 12);
        });
        const [dx, dy, anchor] = g.label || [0, Math.min(...tops) - g.at[1] - 26, "middle"];
        body += tx(x + dx, g.at[1] + dy, short, c, anchor, 14) + tx(x + dx, g.at[1] + dy + 16, val, c, anchor, 13);
        s += `<g class="part" data-id="${pid}" tabindex="0" role="button" aria-label="${aria}">${body}</g>`;
        continue;
      }
      const nums = root.Pins?.labels(p, g.unit) || {}, pin = (n, x, y, a = "middle") => (nums[n] ? tx(x, y, nums[n], SOFT, a, 11) : ""); // the real part's pin numbers, by each lead
      if (p.kind === "rectifier") { // centre at g.at: the two plates left and right, the cathode between them, its lead down
        const [x, y] = g.at;
        let body = `<circle cx="${x}" cy="${y}" r="34" fill="transparent" stroke="${c}" stroke-width="2"/>` +
          ln(`M${x - 16} ${y - 12}V${y + 12}M${x - 16} ${y}H${x - 50}`, c, 3) + ln(`M${x + 16} ${y - 12}V${y + 12}M${x + 16} ${y}H${x + 50}`, c, 3) + // plates
          ln(`M${x - 6} ${y - 14}V${y + 20}H${x + 6}V${y - 14}M${x} ${y + 20}V${y + 50}`, c);                                                          // cathode
        body += pin("plate1", x - 42, y - 10) + pin("plate2", x + 42, y - 10) + pin("cathode", x + 6, y + 46, "start");
        const [dx, dy, anchor] = g.label || [44, 30, "start"];
        body += tx(x + dx, y + dy - 4, short, c, anchor, 14) + tx(x + dx, y + dy + 13, val, c, anchor, 13);
        s += `<g class="part" data-id="${pid}" tabindex="0" role="button" aria-label="${aria}">${body}</g>`;
        continue;
      }
      if (p.kind === "triode" || p.kind === "pentode") { // centre at g.at: plate up, grid left, cathode down; a pentode's screen to the right
        const [x, y] = g.at, pent = p.kind === "pentode", r = pent ? 40 : 34, top = pent ? 60 : 50, gy = pent ? 10 : 0, ky = pent ? 24 : 18, py = pent ? -28 : -16;
        const gs = g.flip && !pent ? -1 : 1; // flip: true puts a triode's grid on the right
        let body = `<circle cx="${x}" cy="${y}" r="${r}" fill="transparent" stroke="${c}" stroke-width="2"/>` +
          ln(`M${x - 16} ${y + py}H${x + 16}M${x} ${y + py}V${y - top}`, c, 3) +                                  // plate
          ln(`M${x - 16} ${y + gy}H${x + 16}`, c, 2, `stroke-dasharray="4 4"`) + ln(`M${x - gs * 16} ${y + gy}H${x - gs * top}`, c) + // grid
          ln(`M${x - 14} ${y + ky + 4}V${y + ky}H${x + 14}M${x} ${y + ky}V${y + top}`, c);                         // cathode
        if (pent) body += ln(`M${x - 16} ${y - 10}H${x + 16}`, c, 2, `stroke-dasharray="4 4"`) + ln(`M${x + 16} ${y - 10}H${x + top}`, c); // screen
        body += pin("plate", x + 6, y - top + 12, "start") + pin("grid", x - gs * (top - 10), y + gy - 6) + pin("cathode", x + 6, y + top - 4, "start") + (pent ? pin("screen", x + top - 10, y - 16) : "");
        const [dx, dy, anchor] = g.label || [pent ? 52 : 44, pent ? 28 : 24, "start"];
        body += tx(x + dx, y + dy - 4, short, c, anchor, 14) + tx(x + dx, y + dy + 13, val, c, anchor, 13);
        s += `<g class="part" data-id="${pid}" tabindex="0" role="button" aria-label="${aria}">${body}</g>`;
        continue;
      }
      if (p.kind === "opamp") { // centre at g.at: minus input upper left, plus lower left, output right (flip: true swaps the inputs)
        const [x, y] = g.at, up = g.flip ? "+" : "−", down = g.flip ? "−" : "+";
        let body = `<path d="M${x - 35} ${y - 40}V${y + 40}L${x + 40} ${y}Z" fill="transparent" stroke="${c}" stroke-width="2.5" stroke-linejoin="round"/>` +
          ln(`M${x - 50} ${y - 20}H${x - 35}M${x - 50} ${y + 20}H${x - 35}M${x + 40} ${y}H${x + 55}`, c) +
          tx(x - 25, y - 14, up, c, "middle", 18) + tx(x - 25, y + 27, down, c, "middle", 18) +
          pin(g.flip ? "plus" : "minus", x - 43, y - 24) + pin(g.flip ? "minus" : "plus", x - 43, y + 16) + pin("out", x + 48, y - 5);
        const [dx, dy, anchor] = g.label || [0, -52, "middle"];
        body += tx(x + dx, y + dy, short && val ? `${short} · ${val}` : short || val, c, anchor, 14);
        s += `<g class="part" data-id="${pid}" tabindex="0" role="button" aria-label="${aria}">${body}</g>`;
        continue;
      }
      const [a, b] = [g.from, g.to];
      let body = ln(`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, "transparent", 22) + symbol(p.kind, a, b, c); // the transparent line: something to tap
      if (p.kind === "pot" && g.wiper) { // the wiper sits where the knob has put it along the track
        const pos = pid in values ? values[pid] : p.position ?? 0.5;
        const share = taper(p.taper, pos), wx = a[0] + (b[0] - a[0]) * share, wy = a[1] + (b[1] - a[1]) * share;
        const vertical = a[0] === b[0], sgn = g.wiper.side === "right" || g.wiper.side === "down" ? 1 : -1;
        const tail = vertical ? [wx + 26 * sgn, wy] : [wx, wy + 26 * sgn], tip = vertical ? [wx + 7 * sgn, wy] : [wx, wy + 7 * sgn];
        const out = vertical ? [g.wiper.reach, wy] : [wx, g.wiper.reach];
        let path = `M${tail[0]} ${tail[1]}L${out[0]} ${out[1]}`;
        for (const [x, y] of g.wiper.then || []) path += `L${x} ${y}`;
        const head = vertical ? `M${tip[0]} ${tip[1]}l${8 * sgn} -6v12z` : `M${tip[0]} ${tip[1]}l-6 ${8 * sgn}h12z`;
        body += ln(`M${tail[0]} ${tail[1]}L${tip[0]} ${tip[1]}`, c, 3) + `<path d="${head}" fill="${c}"/>` + ln(path);
      }
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, vertical = a[0] === b[0];
      const [dx, dy, anchor] = g.label || (vertical ? [20, 0, "start"] : [0, -30, "middle"]);
      body += tx(cx + dx, cy + dy - (short && val ? 4 : -5), short, c, anchor, 14) + (val ? tx(cx + dx, cy + dy + (short ? 13 : 5), val, c, anchor, 13) : "");
      s += `<g class="part" data-id="${pid}" tabindex="0" role="button" aria-label="${aria}">${body}</g>`;
    }
    return s;
  }

  const api = { circuit, symbol, ln, tx, esc };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Draw = api;
})(typeof self !== "undefined" ? self : this);
