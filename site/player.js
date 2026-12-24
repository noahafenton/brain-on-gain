/* Plays what the pool renders (site/pool.js), for the lessons and the editor. The sound itself is made in
   player-worklet.js; this is the page's side of it.

     const player = Player.make({ pool, onHeld });   onHeld: the browser is holding the sound back
     await player.play();                            from a click: browsers insist on one
     player.set("with", version);                    a finished version of a track, crossfaded in at the same place in the riff
     player.level("with", 1);                        how loud each track is; a track starts at 0
     player.drop();                                  forget every version so far (a different riff)
     player.cabinet(ir);                             the speaker cabinet, as an impulse response at 48 kHz; null for none */
(function (root) {
  const RATE = 48000;
  let ids = 0; // one count for every layer, so a newer one always has the higher number

  function make({ pool, onHeld }) {
    let ctx = null, node = null, cab = null, startAt = 0, on = false, ir = null, opening = null;
    const versions = new Map(), levels = new Map();
    const send = (m, transfer) => node?.port.postMessage(m, transfer);
    const show = (track, v) => send({ track, id: v.id, full: v.raw, dc: v.dc, gain: v.gain, length: v.raw.length }); // (copied: the page keeps its own, for the next change)
    const frame = () => Math.ceil((ctx.currentTime + 0.02) * ctx.sampleRate);

    async function open() {
      ctx = new (root.AudioContext || root.webkitAudioContext)({ sampleRate: RATE, latencyHint: "interactive" });
      const mine = ctx;
      ctx.resume().catch(() => {});
      await ctx.audioWorklet.addModule("player-worklet.js");
      if (ctx !== mine) return;
      node = new AudioWorkletNode(ctx, "player", { numberOfInputs: 0, outputChannelCount: [1] });
      through(ir);
      pool.lines().forEach((port) => send({ port }, [port]));
      for (const [t, v] of versions) show(t, v);
      for (const [t, aim] of levels) send({ track: t, aim });
    }
    function through(next) { // the old cabinet fades out as the new one fades in
      ir = next;
      if (!node) return;
      const old = cab, t = ctx.currentTime, gain = ctx.createGain();
      let first = gain, conv = null;
      if (next) {
        const buf = ctx.createBuffer(1, next.length, RATE);
        buf.copyToChannel(next, 0);
        conv = ctx.createConvolver(); conv.normalize = false; conv.buffer = buf; conv.connect(gain); first = conv;
      }
      gain.gain.setValueAtTime(old ? 0 : 1, t); if (old) gain.gain.linearRampToValueAtTime(1, t + 0.04);
      gain.connect(ctx.destination); node.connect(first);
      cab = { first, gain };
      if (old) {
        old.gain.gain.cancelScheduledValues(t); old.gain.gain.setValueAtTime(old.gain.gain.value, t); old.gain.gain.linearRampToValueAtTime(0, t + 0.04);
        setTimeout(() => { try { node.disconnect(old.first); } catch { /* the page has started again since */ } old.gain.disconnect(); }, 200);
      }
    }
    const api = {
      get on() { return on; },
      nextId: () => ++ids,
      // where the riff will be `later` seconds from now, in samples since it started, or null if it isn't playing
      place: (later = 0) => (on && node && ctx.state === "running" ? Math.max(0, Math.round((ctx.currentTime + later) * RATE) - startAt) : null),
      async play() {
        on = true;
        if (navigator.audioSession) navigator.audioSession.type = "playback"; // keep sound on when an iPhone is on silent
        if (ctx && ctx.state !== "running" && ctx.state !== "suspended") api.close();
        if (!ctx) opening = open();
        const mine = ctx;
        ctx.resume().catch(() => {});
        setTimeout(() => { if (on && ctx === mine && !(ctx.state === "running" && ctx.currentTime > 0)) { api.stop(); api.close(); onHeld(); } }, 1500);
        try { await opening; } catch { if (ctx === mine) { on = false; api.close(); } throw Error("no sound"); }
        if (!on || ctx !== mine) return;
        startAt = frame();
        send({ start: startAt });
      },
      stop() { on = false; if (node) send({ stop: frame() }); },
      close() { ctx?.close().catch(() => {}); ctx = node = cab = opening = null; },
      set(track, v) { v.id ??= ++ids; versions.set(track, v); show(track, v); },
      gain(track, v) { send({ track, id: v.id, dc: v.dc, gain: v.gain, length: v.raw.length }); }, // the same version, through another cabinet
      adjust(track, id, gain) { send({ track, id, gain, length: 1 }); }, // a version still coming in, now that its loudness is clearer
      level(track, aim) { levels.set(track, aim); send({ track, aim }); },
      remove(track) { versions.delete(track); api.level(track, 0); },
      drop() { versions.clear(); send({ drop: ids }); },
      cabinet: through,
      wake() { if (on && ctx && ctx.state !== "running") ctx.resume().catch(() => {}); },
    };
    return api;
  }
  root.Player = { make };
})(self);
