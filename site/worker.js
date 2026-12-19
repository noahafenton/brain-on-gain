/* Renders one version of the pedal at a time, off the main thread.
   The circuit comes from circuits/tube-screamer/circuit.yaml, solved by circuit.js. */
importScripts("sound.js", "kernel-wasm.js", "circuit.js", "pedal.js");
const S = self.Sound, C = self.Circuit, P = self.Pedal, dry = {}, TARGET = -21.5, REAL = -17.5; // REAL: fixed gain in dB that keeps true volume differences
let doc;
onmessage = ({ data: m }) => {
  if (m.doc) { doc = m.doc; return; }
  if (m.dry) { dry[m.riff] = m.dry; return; }
  const src = dry[m.riff], scaled = src.map((v) => v * m.p.input), v = P.pedal(doc, m.p), [a, b] = m.window;
  let out = scaled, stage = scaled.slice(a, b);
  if (v) {
    const r = C.run(v.doc, v.settings, scaled, S.RATE, S.OVER, S, ["o1"]), bias = doc.parts.BIAS.value;
    out = r.out;
    stage = r.watched.o1.slice(a, b).map((o) => o - bias);
  }
  const x = S.speaker(out), level = S.loudness(x);
  let g = Math.pow(10, (TARGET - level) / 20), top = 0;
  for (const v of x) top = Math.max(top, Math.abs(v));
  g = Math.min(g, 0.97 / top);
  const audio = Float32Array.from(x, (v) => v * g), view = out.slice(a, b);
  let peak = 0;
  for (const v of stage) peak = Math.max(peak, Math.abs(v));
  postMessage({ key: m.key, seq: m.seq, audio, view, peak, level, real: Math.min(1, Math.pow(10, REAL / 20) / g) }, [audio.buffer]);
};
