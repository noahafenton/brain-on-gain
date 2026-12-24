/* Plays a riff through a circuit on several cores at once, for any page: each worker (learn-worker.js) renders its own
   slice of the riff (see slices in sound.js), and the pieces are joined, put through the speaker and matched in loudness.

     const pool = Pool.make(onBroken);        onBroken: the workers couldn't start
     pool.riff("lead", samples);              what there is to play, in volts at 48 kHz
     pool.doc(circuit);                       the circuit, in the solver's format; sent again only when it's another object
     const { audio, level, withinRails } = await pool.render({ riff, settings, ... });

   Options for render:
     bypass        the guitar straight through
     idle          an amp's idle state, if someone has already worked it out (Circuit.idleFor), so the workers needn't
     output        the point to listen at, instead of the circuit's own output
     freeRunning   the amp has an oscillator of its own (see `later` in circuit.js)
     whole         render in one piece: for a circuit that never settles, so slices of it wouldn't join up
   It rejects if the circuit can't be solved. */
(function (root) {
  const TARGET = -21.5; // LUFS: every page plays at the same level

  function make(onBroken) {
    const S = root.Sound, count = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 2) - 1));
    const waiting = new Map(), lengths = {};
    let ids = 0, sent = null;
    const workers = Array.from({ length: count }, () => {
      const w = new Worker("learn-worker.js");
      w.onerror = () => onBroken();
      w.onmessage = ({ data }) => { const job = waiting.get(data.id); waiting.delete(data.id); if (job) data.failed ? job.reject(Error(data.failed)) : job.resolve(data); };
      return w;
    });
    const all = (m) => workers.forEach((w) => w.postMessage(m));
    const ask = (w, m, transfer = []) => new Promise((resolve, reject) => { m.id = ++ids; waiting.set(m.id, { resolve, reject }); w.postMessage(m, transfer); });
    return {
      doc(doc) { if (doc !== sent) { sent = doc; all({ doc }); } },
      riff(name, samples) { lengths[name] = samples.length; all({ riff: name, samples }); },
      async render({ riff, settings = {}, bypass = false, idle = null, output = null, freeRunning, whole = false }) {
        const slices = S.slices(lengths[riff], whole ? 1 : count), out = new Float32Array(lengths[riff]);
        const got = await Promise.all(slices.map((slice, k) => ask(workers[k], { riff, slice, settings, bypass, idle, output, freeRunning })));
        got.forEach((r, k) => out.set(r.out, slices[k].from));
        const { audio, level } = await ask(workers[0], { master: out, target: TARGET }, [out.buffer]);
        return { audio, level, withinRails: got.every((r) => r.withinRails) };
      },
    };
  }

  root.Pool = { make, TARGET };
})(self);
