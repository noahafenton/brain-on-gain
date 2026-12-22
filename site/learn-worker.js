/* Plays a slice of a riff through a lesson's circuit, off the main thread. The page runs several of these side by side,
   each on its own slice (see slices in sound.js), and joins what they send back. */
importScripts("sound.js", "kernel-wasm.js", "circuit.js");
const S = self.Sound, C = self.Circuit, riffs = {};
let doc;
const cache = new Map(); // each block's recent results, for a circuit that's split into blocks (see play in circuit.js)
onmessage = ({ data: m }) => {
  if (m.doc) { doc = m.doc; cache.clear(); return; }
  if (m.riff && m.samples) { riffs[m.riff] = m.samples; return; }
  if (m.idle) C.useIdle(doc, m.idle);
  if (!m.slice) { // the whole riff, ready to play (the front page's demo asks for this)
    const r = m.bypass ? { out: riffs[m.riff], withinRails: true } : C.play(doc, m.settings, riffs[m.riff], S.RATE, S.OVER, S, cache, m.riff);
    const { audio, level } = S.master(r.out, -21.5); // the same level as the other pages
    return postMessage({ key: m.key, audio, withinRails: r.withinRails, level }, [audio.buffer]);
  }
  const { x, skip, since } = S.sliceOf(riffs[m.riff], m.slice, C.mainsPeriod(doc, S.RATE)), n = m.slice.to - m.slice.from;
  const r = m.bypass ? { out: x, withinRails: true } : C.play(doc, m.settings, x, S.RATE, S.OVER, S, cache, `${m.riff}@${m.slice.from}`, [], since);
  const out = Float32Array.from(r.out.subarray(skip, skip + n));
  postMessage({ key: m.key, part: m.part, out, withinRails: r.withinRails }, [out.buffer]);
};
