/* The speaker cabinet a riff is heard through, for the lessons and the editor: what there is to choose, reading someone's own
   impulse response, and the menu on the page. An impulse response is what a cabinet and microphone answer to a single
   click, and playing a sound through it gives it their tone. It comes after the solver (player.js), so changing it solves nothing.

   It's tone only. A real speaker is also a load whose impedance rises and falls with pitch, which changes what the amp itself
   does. Here the amps drive a plain resistor. */
(function (root) {
  const S = root.Sound || require("./sound.js"), RATE = S.RATE, LONGEST = RATE; // one second is plenty for a cabinet close up

  /* An open-back 1x12, worked out, not recorded: one 12-inch speaker with its resonance at 95 Hz, the rise and fall such a
     cone has between 1.5 and 5 kHz, and the sound off its back, which comes round the open cabinet's sides upside down 1.3 ms later
     and cancels much of the bass. */
  function openBack() {
    const front = new Float64Array(RATE / 10), late = Math.round(0.0013 * RATE);
    front[0] = 1;
    S.filter(front, "hp", 95, 0.9);
    const back = front.slice();
    S.filter(back, "lp", 900, 0.7);
    for (let i = late; i < front.length; i++) front[i] -= 0.45 * back[i - late];
    for (const [f, q, db] of [[420, 0.9, -3], [1500, 1.4, 1.5], [2700, 1.6, 6], [3900, 2.5, 3], [3300, 6, -2.5]]) S.filter(front, "bell", f, q, db);
    S.filter(front, "lp", 5200, 0.6); S.filter(front, "lp", 5600, 1.2);
    return Float32Array.from(front);
  }
  const recorded = (file) => async () => {
    const f = await fetch(file);
    if (!f.ok) throw Error(f.status);
    return read(await f.arrayBuffer()).ir;
  };
  const LIST = [
    { id: "simple", name: "Simple speaker filter", about: "A plain filter with a guitar speaker's general shape: no lows below 80 Hz, a lift around 2.6 kHz, little above 5 kHz.", ir: async () => S.speakerIR() },
    { id: "closed-4x12", name: "Closed-back 4x12", about: "A real one, recorded: four 12-inch 25 W speakers in a closed cabinet, with a dynamic microphone up close to one.", ir: recorded("cabinets/closed-back-4x12.wav") },
    { id: "open-1x12", name: "Open-back 1x12 (synthetic)", about: "Worked out, not recorded: one 12-inch speaker in a small cabinet with an open back, like a combo amp's.", ir: async () => openBack() },
    { id: "none", name: "No cabinet", about: "Straight from the circuit, as if plugged into a mixing desk. Distortion sounds harsh without a speaker to soften it.", ir: async () => null },
  ];
  const USUAL = { amp: "closed-4x12", pedal: "simple" };

  // ---------- someone's own file ----------
  /* Reads a WAV file's bytes into { ir, notes }: at 48 kHz, one channel, no more than a second. Throws an Error whose
     message is for the person who picked the file. */
  function read(bytes) {
    const d = new DataView(bytes), text = (at) => String.fromCharCode(...new Uint8Array(bytes, at, 4)), notes = [];
    if (d.byteLength < 12 || text(0) !== "RIFF" || text(8) !== "WAVE") throw Error("That isn't a WAV file. Impulse responses usually come as .wav.");
    let fmt = null, data = null;
    for (let at = 12; at + 8 <= d.byteLength; ) {
      const size = d.getUint32(at + 4, true), start = at + 8;
      if (text(at) === "fmt " && start + 16 <= d.byteLength) {
        fmt = { kind: d.getUint16(start, true), channels: d.getUint16(start + 2, true), rate: d.getUint32(start + 4, true), frame: d.getUint16(start + 12, true), bits: d.getUint16(start + 14, true) };
        if (fmt.kind === 0xfffe && size >= 26 && start + 26 <= d.byteLength) fmt.kind = d.getUint16(start + 24, true); // the kind proper is further on
      } else if (text(at) === "data") { data = { at: start, size: Math.min(size, d.byteLength - start) }; if (fmt) break; }
      at = start + size + (size % 2);
    }
    if (!fmt || !data) throw Error("That WAV file is damaged: part of it is missing.");
    const { kind, channels, rate, bits } = fmt, wide = bits / 8, frame = channels * wide;
    const sample = kind === 1 && { 8: (p) => (d.getUint8(p) - 128) / 128, 16: (p) => d.getInt16(p, true) / 32768, 24: (p) => (d.getUint16(p, true) + d.getInt8(p + 2) * 65536) / 8388608, 32: (p) => d.getInt32(p, true) / 2147483648 }[bits]
      || kind === 3 && { 32: (p) => d.getFloat32(p, true), 64: (p) => d.getFloat64(p, true) }[bits];
    if (!sample) throw Error("That WAV file is stored in a way this page can't read. Save it as 16-bit, 24-bit or 32-bit PCM.");
    if (!channels || rate < 8000 || rate > 384000) throw Error("That WAV file is damaged: its sample rate or channel count makes no sense.");
    const n = Math.floor(data.size / frame);
    if (n > 10 * rate) throw Error("That file is more than ten seconds long, so it looks like a recording, not an impulse response.");
    let x = new Float64Array(n), top = 0;
    for (let i = 0; i < n; i++) { x[i] = sample(data.at + i * frame); if (!Number.isFinite(x[i])) throw Error("That WAV file is damaged: some of its numbers aren't numbers."); top = Math.max(top, Math.abs(x[i])); }
    if (top < 1e-6) throw Error(channels > 1 ? "The left channel of that file is silent." : "That file is empty or silent.");
    if (channels > 1) notes.push("left channel only");
    let first = 0; // silence before the click would only make the sound late
    while (Math.abs(x[first]) < top / 100) first++;
    x = x.subarray(Math.max(0, first - Math.ceil(rate / 3000)));
    if (rate !== RATE) {
      const padded = new Float64Array(16 + Math.min(x.length, Math.ceil(rate * 1.1))); // (room for the filter to ring before a sudden start)
      padded.set(x.subarray(0, padded.length - 16), 16);
      x = convert(padded, rate); notes.push(`converted from ${rate / 1000} kHz`);
    }
    if (x.length > LONGEST) { x = x.slice(0, LONGEST); for (let i = 0; i < 2400; i++) x[LONGEST - 1 - i] *= i / 2400; notes.push("first second only"); }
    return { ir: Float32Array.from(x), notes };
  }
  function convert(x, rate) { // to 48 kHz, with a windowed-sinc filter
    const step = rate / RATE, cut = Math.min(1, 1 / step) * 0.96, half = Math.ceil(32 / cut), out = new Float64Array(Math.max(1, Math.floor(x.length / step)));
    for (let n = 0; n < out.length; n++) {
      const c = n * step;
      let s = 0;
      for (let i = Math.max(0, Math.ceil(c - half)), end = Math.min(x.length - 1, Math.floor(c + half)); i <= end; i++) {
        const t = i - c, w = 0.42 + 0.5 * Math.cos((Math.PI * t) / half) + 0.08 * Math.cos((2 * Math.PI * t) / half);
        s += x[i] * w * (t ? Math.sin(Math.PI * cut * t) / (Math.PI * t) : cut);
      }
      out[n] = s * step; // (an impulse response's samples are per second: a finer one has smaller steps)
    }
    return out;
  }
  // Every cabinet at about the same loudness as the simple filter, whatever level its file was saved at
  function even(ir) {
    const loud = (h) => { // its average gain from 100 Hz to 5 kHz, each octave counting the same
      let s = 0, n = 0;
      for (let f = 100; f < 5000; f *= 1.06, n++) { let re = 0, im = 0; for (let i = 0; i < h.length; i++) { const a = (2 * Math.PI * f * i) / RATE; re += h[i] * Math.cos(a); im -= h[i] * Math.sin(a); } s += re * re + im * im; }
      return Math.sqrt(s / n);
    };
    const g = loud(S.speakerIR()) / loud(ir);
    return ir.map((v) => v * g);
  }

  // An amp has an output transformer, with a winding for the speaker; anything else is a pedal, or part of one
  const kindOf = (parts) => (Object.values(parts).some((p) => p.kind === "transformer" && p.windings?.includes("speaker")) ? "amp" : "pedal");

  // ---------- the menu ----------
  const KEY = "cabinet", MINE = "cabinet.mine"; // this browser's choice for amps and for pedals, and its own file: it never leaves this computer
  const store = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const keep = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch { return false; } };
  const pack = (x) => { let s = ""; const b = new Uint8Array(x.buffer, x.byteOffset, x.byteLength); for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); };
  const unpack = (t) => new Float32Array(Uint8Array.from(atob(t), (c) => c.charCodeAt(0)).buffer);

  /* Puts the menu in `el`. kind: "amp" or "pedal", which start on different cabinets and remember their own. versions(): what's
     playing, as [track, version] pairs, to be matched in loudness again. changed(): it's done. Hands back { kind(k) } for a
     page whose circuit changes from one to the other. */
  function mount({ el, kind, pool, player, versions, say, changed = () => {} }) {
    const made = new Map();
    let mine = store(MINE), now = null, turn = 0;
    try { if (mine) mine = { name: String(mine.name), ir: unpack(mine.data) }; } catch { mine = null; }
    el.innerHTML = `<label class="check">Speaker <select></select></label><input type="file" accept=".wav,audio/wav,audio/x-wav" hidden>`;
    const select = el.querySelector("select"), file = el.querySelector("input");
    const all = () => [...LIST, ...(mine ? [{ id: "mine", name: mine.name, about: "Your own file. It stays in this browser.", ir: async () => mine.ir }] : [])];
    function draw() {
      select.replaceChildren(...[...all(), { id: "file", name: mine ? "Another file of yours…" : "Your own impulse response (WAV)…" }].map((c) => new Option(c.name, c.id)));
      select.value = now; select.title = all().find((c) => c.id === now)?.about || "";
    }
    async function use(id) {
      const mineNow = ++turn, choice = all().find((c) => c.id === id) || LIST[0];
      now = choice.id; draw();
      try {
        if (!made.has(choice.id)) made.set(choice.id, await choice.ir().then((ir) => ir && even(ir)));
      } catch { if (mineNow === turn) { say("That speaker cabinet couldn't load. Check your connection, then pick it again."); if (choice.id !== "simple") use("simple"); } return; }
      if (mineNow !== turn) return;
      const ir = made.get(choice.id);
      pool.cabinet(ir); player.cabinet(ir);
      await Promise.all(versions().map(async ([track, v]) => { const m = await pool.match(v); if (m && m.ir === ir) { Object.assign(v, m); player.gain(track, v); } }));
      if (mineNow === turn) changed();
    }
    const pick = (id) => { keep(KEY, { ...store(KEY), [kind]: id }); return use(id); };
    select.addEventListener("change", () => { if (select.value === "file") { select.value = now; file.click(); } else pick(select.value); });
    file.addEventListener("change", async () => {
      const f = file.files[0];
      file.value = "";
      if (!f) return;
      try {
        if (f.size > 40e6) throw Error("That file is too big to be an impulse response.");
        const { ir, notes } = read(await f.arrayBuffer());
        mine = { name: f.name.replace(/\.wav$/i, "").slice(0, 40), ir }; made.delete("mine");
        if (!keep(MINE, { name: mine.name, data: pack(ir) })) notes.push("too big to remember for next time");
        await pick("mine");
        say(`Playing through ${mine.name}${notes.length ? ` (${notes.join(", ")})` : ""}.`);
      } catch (e) { say(e.message || "That file couldn't be read."); }
    });
    const start = () => use(store(KEY)?.[kind] || USUAL[kind]);
    if (kind) start(); // (or once the page knows)
    return { kind(k) { if (k !== kind) { kind = k; start(); } } };
  }

  const api = { LIST, USUAL, read, even, openBack, kindOf, mount };
  if (typeof module !== "undefined") module.exports = api; else root.Cabinets = api;
})(typeof self !== "undefined" ? self : this);
