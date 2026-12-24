/* Plays a riff through a circuit on several cores at once, for any page. Each worker (learn-worker.js) solves its own part of
   the riff, and the parts are joined and matched in loudness.

     const pool = Pool.make(onBroken);        onBroken: the workers couldn't start
     pool.riff("lead", samples);              what there is to play, in volts at 48 kHz
     pool.doc(circuit);                       the circuit, in the solver's format; sent again only when it's another object
     pool.cabinet(ir);                        the speaker cabinet, for matching loudness through it (null: none)
     const version = await pool.render({ track: "with", riff, settings, ... });

   A version is { raw, dc, gain, level, withinRails, ... }: raw volts, the steady voltage to take off, the gain that makes
   it as loud as every other, and how loud it really is in LUFS. The cabinet comes after all that (player.js), so another one
   needs no solving, only pool.match(version).

   Turning a knob would mean solving the whole riff again before anything is heard. So if `was` (the version playing now)
   and `player` are given, the riff is solved in two goes. First, from just ahead of where it's playing: the circuit carries on
   from the state it was in there, as a real one does, and what it works out goes straight to the player. The change
   settles within a few hundredths of a second. Then the whole riff, exactly, from rest, to take over from that.

   Only the newest version of a track matters. A render that's overtaken resolves to null, and stops within milliseconds; but
   not before its first notes are out, so a knob that's still turning is heard on the way.

   Options for render:
     track, riff, settings
     was, player   the version now playing, and the player it's in (player.js)
     onEarly       called with { level } when the first notes are out
     onIdle        called with an amp's idle state when a worker has worked it out (for Circuit.useIdle)
     bypass        the guitar straight through
     idle          an amp's idle state, if it's known (Circuit.idleFor)
     output        the point to listen at, instead of the circuit's own output
     freeRunning   the amp has an oscillator of its own (see `later` in circuit.js)
     whole         render in one piece: for a circuit that never settles, so slices of it wouldn't join up
   It rejects if the circuit can't be solved. */
(function (root) {
  const TARGET = -21.5; // LUFS: every page plays at the same level
  const RUNUP = 1200, PART = 9600; // samples: how long a change is given to settle before it's heard, and how much each worker does at a time

  function make(onBroken) {
    const S = root.Sound, count = Math.max(2, Math.min(10, (navigator.hardwareConcurrency || 2) - 1));
    const riffs = {}, tracks = new Map(), queue = [];
    let ids = 0, doc = null, cab = null, pace = 800; // pace: milliseconds of one core for a second of sound, as last measured
    const workers = Array.from({ length: count }, () => {
      const w = { port: new Worker("learn-worker.js"), job: null };
      w.port.onerror = () => onBroken();
      w.port.onmessage = ({ data }) => {
        const job = w.job;
        if (!job || job.id !== data.id) return;
        if (data.early) return job.early(data.early);
        w.job = null;
        if (data.dropped || job.render?.dead) job.resolve(null); else if (data.failed) job.reject(Error(data.failed)); else job.resolve(data);
        next();
      };
      return w;
    });
    const all = (m) => workers.forEach((w) => w.port.postMessage(m));
    function next() {
      for (const w of workers) if (!w.job && queue.length) {
        const job = (w.job = queue.shift());
        job.id = ++ids;
        w.port.postMessage({ ...job.message, id: job.id }, job.transfer || []);
      }
    }
    const ask = (render, message, { transfer, early } = {}) => new Promise((resolve, reject) => { queue.push({ render, message, transfer, early, resolve, reject }); next(); });
    function kill(render) { // stop working on it: something newer has taken its place
      if (!render || render.dead) return;
      render.dead = true;
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].render === render) queue.splice(i, 1)[0].resolve(null);
      for (const w of workers) if (w.job?.render === render) w.port.postMessage({ dropped: w.job.id });
      render.resolve(null);
    }

    function ahead(render) { // the first go: true if it's worth it, and render.early is set once it's heard
      const { o } = render, was = o.was, now = o.player?.place();
      if (!was || o.bypass || o.whole || now == null || was.riff !== o.riff || was.doc !== doc || !was.states?.length) return false;
      const length = riffs[o.riff].length, load = pace / 1000 / count; // the share of this machine that keeping up takes
      if (load > 0.6) return false; // it would only stutter
      const exact = (length + count * S.WARM * S.RATE) * load, cover = Math.min(length, Math.max(3 * PART, (1.4 * exact + 0.3 * S.RATE) / (1 - load)));
      // How far ahead of the riff to start, so it isn't overtaken: the time to solve the run-up (up to 11 ms more, to reach a
      // saved state) and the 32 ms the player wants in hand, and 20 ms for messages to get about.
      const lead = Math.round((((RUNUP / S.RATE + 0.043) * pace) / 1000 + 0.02) * S.RATE), layer = o.player.nextId();
      // The first notes can be quiet ones, and a poor guide to how loud the rest is. The parts further on are solved before
      // they're heard, so each one that comes in sets the loudness right, and keeps the peaks ahead from clipping.
      const heard = [];
      let guessed = false;
      const louder = () => { if (guessed && !render.dead) o.player.adjust(o.track, layer, S.evenly(heard, was.gain, TARGET)); };
      for (let done = 0, at = (now + lead) % length, first = true; done < cover; first = false) {
        const to = Math.min(length, at + (done < PART ? PART / 2 : PART)), from = at; // (short ones first, so the next core soon takes over)
        let k = was.states.length - 1; // the last saved state that leaves time for the run-up
        while (k > 0 && was.states[k][0] > from - RUNUP) k--;
        const [start, state] = was.states[k][0] <= from ? was.states[k] : [0, null];
        if (state) ask(render, { riff: o.riff, settings: o.settings || {}, output: o.output, track: o.track, layer, first, start, state, from, to, was: { volts: was.raw.slice(from, to), dc: was.dc, gain: was.gain } }, { early: (g) => { guessed = true; if (!render.dead) o.onEarly?.(g); early(render); } })
          .then((r) => { if (r) { heard.push(r.heard); louder(); pace += (r.took - pace) * 0.2; } else if (first) early(render); }, () => early(render)); // (if it can't be solved, the second go will say so)
        else if (first) return false;
        done += to - from; at = to % length;
      }
      return true;
    }
    function early(render) {
      if (render.early) return;
      render.early = true;
      const t = tracks.get(render.o.track);
      if (t.now === render && t.next) begin(t, t.next);
    }
    async function work(render) {
      const { o } = render, mine = doc;
      if (!ahead(render)) early(render);
      if (render.dead) return null;
      let idle = o.idle;
      if (!idle && !o.bypass && Object.values(doc.parts).some((p) => p.kind === "mains")) {
        idle = (await ask(render, { rest: true, settings: o.settings || {} }))?.idle;
        if (!idle) return null;
        o.onIdle?.(idle);
      }
      const length = riffs[o.riff].length, slices = S.slices(length, o.whole ? 1 : count), raw = new Float32Array(length);
      const got = await Promise.all(slices.map((slice) => ask(render, { riff: o.riff, slice, settings: o.settings || {}, bypass: o.bypass, idle, output: o.output, freeRunning: o.freeRunning })));
      if (got.some((r) => !r)) return null;
      got.forEach((r, k) => raw.set(r.out, slices[k].from));
      if (!o.bypass) pace = Math.max(...got.map((r) => r.took));
      const v = { raw, riff: o.riff, doc: mine, states: got.flatMap((r) => r.states), withinRails: got.every((r) => r.withinRails) };
      let m;
      do m = await match(v, render); while (m && m.ir !== cab); // (it changed meanwhile)
      return m && { ...v, ...m };
    }
    function match(v, render = null) {
      const ir = cab;
      return ask(render, { match: v.raw, ir }).then((m) => m && { dc: m.dc, gain: m.gain, level: m.level, ir });
    }
    function begin(t, render) {
      kill(t.now);
      t.now = render; t.next = null;
      const done = (settle) => (x) => { settle(x); if (t.now === render) { t.now = null; if (t.next) begin(t, t.next); } };
      work(render).then(done(render.resolve), done((e) => (render.dead ? render.resolve(null) : render.reject(e))));
    }
    return {
      doc(d) {
        if (d === doc) return;
        doc = d;
        for (const t of tracks.values()) { t.next?.resolve(null); t.next = null; kill(t.now); } // they were for the last one
        all({ doc });
      },
      riff(name, samples) { riffs[name] = samples; all({ riff: name, samples }); },
      cabinet(ir) { cab = ir; },
      match,
      lines: () => workers.map((w) => { const { port1, port2 } = new MessageChannel(); w.port.postMessage({ player: port1 }, [port1]); return port2; }), // each worker's own way to the player
      cancel(track) { const t = tracks.get(track); if (t) { t.next?.resolve(null); t.next = null; kill(t.now); t.now = null; } },
      render(o) {
        return new Promise((resolve, reject) => {
          const render = { o, resolve, reject, dead: false, early: false };
          if (!tracks.has(o.track)) tracks.set(o.track, { now: null, next: null });
          const t = tracks.get(o.track);
          if (t.now && !t.now.dead && !t.now.early) { t.next?.resolve(null); t.next = render; } else begin(t, render);
        });
      },
    };
  }

  root.Pool = { make, TARGET };
})(self);
