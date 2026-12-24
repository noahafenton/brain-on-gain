/* The page's sound, sample by sample, in the browser's audio thread (site/player.js sets it up). It loops a riff, and
   changes from one version of it to another without losing the place or clicking.

   Each track (the two sides of a comparison) is a stack of layers, oldest at the bottom. A layer is one version of the riff:
   raw volts, NaN where they haven't been worked out yet, the steady voltage to take off, and the gain that makes it as loud as
   the rest. A complete layer fades in over what's under it, which is then dropped. An incomplete one, still being solved as
   it plays, fades in once it has a little in hand; if the sound catches it up, it fades out again and what's under it is heard. */
const FADE = 960, AHEAD = 1536, EASE = 480, TAIL = 4800; // samples: a crossfade, what an incomplete layer needs in hand to come in, and the riff's own ends

class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.tracks = new Map(); this.start = Infinity; this.end = Infinity; this.on = 0;
    this.port.onmessage = ({ data }) => this.take(data);
  }
  take(m) {
    if (m.port) { m.port.onmessage = ({ data }) => this.take(data); return; } // a worker's own line in, so a busy page can't hold the sound up
    if (m.start !== undefined) { this.start = m.start; this.end = Infinity; return; }
    if (m.stop !== undefined) { this.end = m.stop; return; }
    if (m.drop) { for (const t of this.tracks.values()) t.gone = Math.max(t.gone, m.drop); for (const t of this.tracks.values()) for (const l of t.layers) if (l.id <= m.drop) l.leave = true; return; }
    let t = this.tracks.get(m.track);
    if (!t) this.tracks.set(m.track, (t = { layers: [], gain: 0, aim: 0, gone: 0 }));
    if (m.aim !== undefined) { t.aim = m.aim; return; }
    if (m.id <= t.gone) return; // from a riff we've left, or older than what's playing
    let l = t.layers.find((x) => x.id === m.id);
    if (!l) {
      if (m.length === 1) return; // it's gone already
      l = { id: m.id, data: m.full || new Float32Array(m.length).fill(NaN), leads: [], mix: 0, dc: 0, gain: 0, aim: null, top: 1e-9, full: !!m.full, spent: false, leave: false };
      t.layers.push(l); t.layers.sort((a, b) => a.id - b.id);
    }
    if (m.gain !== undefined) { if (l.aim === null) { l.gain = m.gain; l.dc = m.dc; } l.aim = m.gain; }
    if (m.piece) { l.data.set(m.piece, m.at); for (const v of m.piece) l.top = Math.max(l.top, Math.abs(v - l.dc)); }
    if (m.lead) l.leads.push({ from: m.leadAt, x: m.lead }); // the end of the piece before, as the next one solved it: they're blended there
  }
  value(l, p) {
    let v = l.data[p];
    for (const { from, x } of l.leads) if (p >= from && p < from + x.length) { const w = (p - from + 1) / (x.length + 1); v = Number.isNaN(v) ? x[p - from] : v + (x[p - from] - v) * w; }
    return (v - l.dc) * l.gain;
  }
  track(t, frame, out) {
    // which layers are coming in or going out, decided once a block
    for (const l of t.layers) {
      l.want = Math.min(l.aim ?? 0, 0.85 / l.top); // its loudness is a guess while it comes in: whatever that says, no peak it holds may clip
      if (!l.mix) l.gain = l.want;
      const p = frame % l.data.length, has = (k) => p + k >= l.data.length || !Number.isNaN(l.data[p + k]); // (past the riff's end is a new pass)
      if (l.leave || l.aim === null) l.target = 0;
      else if (l.full) l.target = 1;
      else if (l.target) { l.target = has(0) && has(FADE / 2) && has(FADE + 128) ? 1 : 0; if (!l.target) l.spent = true; }
      else l.target = !l.spent && has(0) && has(AHEAD / 2) && has(AHEAD) ? 1 : 0;
    }
    t.layers = t.layers.filter((l) => !(l.leave && l.mix === 0));
    for (let i = 0; i < out.length; i++) {
      let v = 0;
      for (const l of t.layers) {
        if (l.target && !l.told) { l.told = true; this.port.postMessage({ heard: l.id, whole: l.full }); } // (for the tests, which time it)
        if (l.mix !== l.target) l.mix = l.target ? Math.min(1, l.mix + 1 / FADE) : Math.max(0, l.mix - 1 / FADE);
        if (!l.mix) continue;
        const n = l.data.length, p = (frame + i) % n;
        let x = this.value(l, p);
        if (Number.isNaN(x)) x = v; // nothing there after all
        if (p < EASE) x *= p / EASE; else if (n - 1 - p < TAIL) x *= (n - 1 - p) / TAIL;
        v += (x - v) * l.mix;
        l.gain += (l.want - l.gain) * (l.want < l.gain ? 0.003 : 0.0005); // down faster than up
      }
      t.gain += (t.aim - t.gain) * 0.0026; // about 8 ms
      out[i] += v * t.gain;
    }
    const top = t.layers.findLast((l) => l.full && l.mix === 1); // it covers whatever's under it
    if (top) { t.gone = Math.max(t.gone, top.id - 1); t.layers = t.layers.filter((l) => l.id >= top.id); }
    while (t.layers.length > 6) t.layers.splice(1, 1);
  }
  process(_, [[out]]) {
    out.fill(0);
    if (currentFrame + out.length > this.start && (this.on > 0 || currentFrame < this.end)) {
      const frame = currentFrame - this.start;
      if (frame >= 0) for (const t of this.tracks.values()) this.track(t, frame, out);
      for (let i = 0; i < out.length; i++) { this.on = Math.max(0, Math.min(1, this.on + (currentFrame + i < this.end ? 1 : -1) / FADE)); out[i] *= this.on; }
    }
    return true;
  }
}
registerProcessor("player", Player);
