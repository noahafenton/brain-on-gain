/* Plays the distorted riff through the tone section, off the main thread. */
importScripts("sound.js", "kernel-wasm.js", "circuit.js");
const S = self.Sound, C = self.Circuit, clip = {}, TARGET = -21.5, REAL = -17.5; // same levels as worker.js
let doc;
onmessage = ({ data: m }) => {
  if (m.doc) { doc = m.doc; return; }
  if (m.clip) { clip[m.riff] = m.clip; return; }
  const src = clip[m.riff];
  const r = m.bypass ? { out: src, withinRails: true } : C.run(doc, m.settings, src, S.RATE, S.OVER, S);
  const x = S.speaker(r.out), level = S.loudness(x);
  let g = Math.pow(10, (TARGET - level) / 20), top = 0;
  for (const v of x) top = Math.max(top, Math.abs(v));
  g = Math.min(g, 0.97 / top);
  const audio = Float32Array.from(x, (v) => v * g);
  postMessage({ key: m.key, audio, withinRails: r.withinRails, real: Math.min(1, Math.pow(10, REAL / 20) / g) }, [audio.buffer]);
};
