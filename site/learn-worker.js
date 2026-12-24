/* Plays a riff, or a slice of one, through a circuit, off the main thread. Pages run several of these side by side, each on
   its own slice, and join what they send back (pool.js). The front page's demo uses one alone. */
importScripts("sound.js", "kernel-wasm.js", "circuit.js");
const S = self.Sound, C = self.Circuit, riffs = {};
let doc, heard; // the circuit, and the same circuit listened to at each other point asked for
const cache = new Map(); // each block's recent results, for a circuit that's split into blocks (see play in circuit.js)
const at = (output) => (!output || output === doc.output ? doc : (heard[output] ??= { ...doc, output }));
const finite = (x) => { for (const v of x) if (!Number.isFinite(v)) throw Error("the circuit didn't settle"); return x; };

onmessage = async ({ data: m }) => {
  await C.ready; // the WebAssembly kernel: the first riff is worth waiting a few milliseconds for it
  if (m.doc) { doc = m.doc; heard = {}; cache.clear(); return; }
  if (m.riff && m.samples) { riffs[m.riff] = m.samples; return; }
  try {
    if (m.master) { // slices joined up: through the speaker, at the usual loudness
      const { audio, level } = S.master(m.master, m.target);
      return postMessage({ id: m.id, audio, level }, [audio.buffer]);
    }
    if (!m.slice) { // the whole riff, ready to play (the front page's demo asks for this)
      const r = m.bypass ? { out: riffs[m.riff], withinRails: true } : C.play(doc, m.settings, riffs[m.riff], S.RATE, S.OVER, S, cache, m.riff);
      const { audio, level } = S.master(r.out, -21.5); // the same level as the other pages
      return postMessage({ key: m.key, audio, withinRails: r.withinRails, level }, [audio.buffer]);
    }
    const n = m.slice.to - m.slice.from, d = m.bypass ? null : at(m.output);
    if (d && m.idle) C.useIdle(d, m.idle);
    if (d && m.freeRunning !== undefined) d.free_running = m.freeRunning;
    const { x, skip, since } = S.sliceOf(riffs[m.riff], m.slice, d ? C.mainsPeriod(d, S.RATE) : 1);
    const r = m.bypass ? { out: x, withinRails: true } : C.play(d, m.settings, x, S.RATE, S.OVER, S, cache, `${m.riff}@${m.slice.from}@${d.output}`, [], since);
    const out = finite(Float32Array.from(r.out.subarray(skip, skip + n)));
    postMessage({ id: m.id, out, withinRails: r.withinRails }, [out.buffer]);
  } catch (e) { postMessage({ id: m.id, key: m.key, failed: String(e.message || e) }); }
};
