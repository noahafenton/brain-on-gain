/* Plays a riff, or part of one, through a circuit, off the main thread. Pages run several of these side by side, each on
   its own part (pool.js, which says what each kind of job is for). The front page's demo uses one alone. */
importScripts("sound.js", "kernel-wasm.js", "circuit.js");
const S = self.Sound, C = self.Circuit, riffs = {}, TARGET = -21.5;
let doc, heard = {}, player = null, dropped = 0; // the circuit; it listened to at each other point asked for; the line to the player; the newest job called off
const cache = new Map(); // each block's recent results, for a circuit that's split into blocks (see play in circuit.js)
const at = (output) => (!output || output === doc.output ? doc : (heard[output] ??= { ...doc, output }));

// Letting messages in between one stretch of solving and the next, so a job can be called off within a few milliseconds
const tick = new MessageChannel(), waiting = [];
tick.port1.onmessage = () => waiting.shift()();
const breathe = () => new Promise((r) => { waiting.push(r); tick.port2.postMessage(0); });

const run = async (m, d, x, opts, piece) => {
  const steps = C.running(d, m.settings, x, S.RATE, S.OVER, S, [], [], { ...opts, pace: true });
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
    piece(value);
    await breathe();
    if (dropped >= m.id) throw 0;
  }
};

/* A little of the riff, right away: the circuit carries on from the state it was in just before (m.state, saved when the version
   now playing was solved), as a real one does when you turn its knob. What it works out goes straight to the player as it comes.
   The run-up, m.start to m.from, lets the change settle; the end of it is blended with the part before. */
async function quick(m) {
  const riff = riffs[m.riff], d = at(m.output), lead = Math.min(32, m.start), skip = m.from - m.start, blend = m.first ? 0 : Math.min(384, skip);
  const x = riff.subarray(m.start - lead, Math.min(riff.length, m.to + S.AHEAD)), over = d.oversample || S.OVER, fir = S.at(over), began = performance.now();
  let sent = m.from, guessed = !m.first;
  const on = { track: m.track, id: m.layer, length: riff.length };
  const send = (ready, part) => { // everything up to sample `ready` of the riff is known, and part(a, b) gives some of it
    ready = Math.min(ready, m.to);
    if (!guessed) { // how loud it is, from its first 20 ms
      if (ready - m.from < 960) return;
      const first = part(m.from, ready), g = S.likely(first, { ...m.was, volts: m.was.volts.subarray(0, first.length) }, TARGET);
      player?.postMessage({ ...on, dc: g.dc, gain: g.gain });
      postMessage({ id: m.id, early: g });
      guessed = true;
    }
    if (ready <= sent) return;
    const piece = part(sent, ready), msg = { ...on, piece, at: sent };
    for (const v of piece) if (!Number.isFinite(v)) throw Error("the circuit didn't settle");
    if (sent === m.from && blend) { msg.lead = part(m.from - blend, m.from); msg.leadAt = m.from - blend; }
    player?.postMessage(msg, [piece.buffer]);
    sent = ready;
  };
  const r = await run(m, d, x, { start: m.state || undefined, from: m.start * over, lead }, (v) => send(m.start + v.done / over - 17, (a, b) => fir.down(v.out, a - m.start, b - m.start)));
  send(m.to, (a, b) => r.out.slice(a - m.start, b - m.start));
  return { heard: S.compare(r.out.subarray(m.from - m.start, m.to - m.start), m.was), took: ((performance.now() - began) * S.RATE) / (m.to + S.AHEAD - m.start) };
}

/* The riff from m.slice.from to m.slice.to, exactly: from the circuit at rest, with half a second's run-up (sliceOf in
   sound.js). Hands back the state it was in every PACE samples, and at the riff's very start (null: at rest), for `quick` to carry on from. */
async function slice(m) {
  if (m.bypass) return { out: riffs[m.riff].slice(m.slice.from, m.slice.to), withinRails: true, states: [], took: 0 };
  const d = at(m.output), n = m.slice.to - m.slice.from;
  if (m.idle) C.useIdle(d, m.idle);
  if (m.freeRunning !== undefined) d.free_running = m.freeRunning;
  const { x, skip, since } = S.sliceOf(riffs[m.riff], m.slice, C.mainsPeriod(d, S.RATE)), start = C.later(d, m.settings, since) || undefined;
  const from = m.slice.from - skip, states = m.slice.from === 0 ? [[0, start || null]] : [], began = performance.now();
  const r = await run(m, d, x, { start }, (v) => { const p = v.done / v.over; if (p >= skip && p < skip + n) states.push([from + p, v.state()]); });
  const out = r.out.slice(skip, skip + n);
  for (const v of out) if (!Number.isFinite(v)) throw Error("the circuit didn't settle");
  return { out, withinRails: r.withinRails, states, took: ((performance.now() - began) * S.RATE) / x.length }; // took: milliseconds for each second of sound
}

onmessage = async ({ data: m }) => {
  if (m.player) { player = m.player; return; }
  if (m.dropped) { dropped = m.dropped; return; }
  await C.ready; // the WebAssembly kernel: the first riff is worth waiting a few milliseconds for it
  if (m.doc) { doc = m.doc; heard = {}; cache.clear(); return; }
  if (m.riff && m.samples) { riffs[m.riff] = m.samples; return; }
  try {
    if (m.demo) { // the whole riff, ready to play (the front page)
      const r = m.bypass ? { out: riffs[m.riff], withinRails: true } : C.play(doc, m.settings, riffs[m.riff], S.RATE, S.OVER, S, cache, m.riff);
      const { audio, level } = S.master(r.out, TARGET);
      return postMessage({ key: m.key, audio, withinRails: r.withinRails, level }, [audio.buffer]);
    }
    if (dropped >= m.id) throw 0;
    let done;
    if (m.match) done = S.matched(m.match, m.ir, TARGET); // how loud a finished version is, through a cabinet
    else if (m.rest) { C.idle(doc, m.settings); done = { idle: C.idleFor(doc, m.settings) }; } // an amp's idle state
    else done = m.part ? await quick(m) : await slice(m);
    postMessage({ id: m.id, ...done }, done.out ? [done.out.buffer] : []);
  } catch (e) { postMessage({ id: m.id, key: m.key, failed: String(e?.message || e), dropped: e === 0 }); }
};
