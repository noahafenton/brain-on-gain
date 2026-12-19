/* Plays a riff through the circuit being drawn in the editor, off the main thread. The circuit
   comes with each request, since it changes as you draw. */
importScripts("sound.js", "kernel-wasm.js", "circuit.js");
const S = self.Sound, C = self.Circuit, riffs = {}, TARGET = -21.5; // the same level as the lessons
onmessage = ({ data: m }) => {
  if (m.samples) { riffs[m.riff] = m.samples; return; }
  const src = riffs[m.riff];
  try {
    const r = m.bypass ? { out: src, withinRails: true } : C.run(m.doc, {}, src, S.RATE, S.OVER, S);
    const x = S.speaker(r.out), level = S.loudness(x);
    let top = 0;
    for (const v of x) { if (!Number.isFinite(v)) throw Error("not finite"); top = Math.max(top, Math.abs(v)); }
    const g = Math.min(Math.pow(10, (TARGET - level) / 20), 0.97 / (top || 1));
    const audio = Float32Array.from(x, (v) => v * g);
    postMessage({ key: m.key, audio, withinRails: r.withinRails, level }, [audio.buffer]);
  } catch {
    postMessage({ key: m.key, failed: true });
  }
};
