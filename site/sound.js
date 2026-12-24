/* Sound handling shared by every page: 4x resampling for the circuit solver, a simple
   speaker-style filter, and loudness measurement. Runs on the page, in workers, and in Node. */
(function (root) {
  const RATE = 48000, OVER = 4;

  // Upsampling and downsampling with one windowed-sinc filter, 4x unless a circuit asks for another rate (see `at`)
  function resampler(over) {
    const TAPS = 32 * over + 1, FIR = new Float64Array(TAPS);
    for (let i = 0, sum = 0; i < TAPS; i++) {
      const x = i - (TAPS - 1) / 2, fc = 0.46 / over;
      const sinc = x ? Math.sin(2 * Math.PI * fc * x) / (Math.PI * x) : 2 * fc;
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (TAPS - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (TAPS - 1));
      sum += FIR[i] = sinc * w;
      if (i === TAPS - 1) for (let k = 0; k < TAPS; k++) FIR[k] /= sum;
    }
    const HALF = (TAPS - 1) / 2;
    function up(x) {
      const y = new Float64Array(x.length * over);
      for (let n = 0; n < y.length; n++) {
        let s = 0;
        for (let m = Math.ceil((n - HALF) / over), end = Math.floor((n + HALF) / over); m <= end; m++)
          if (m >= 0 && m < x.length) s += x[m] * FIR[n - m * over + HALF];
        y[n] = s * over;
      }
      return y;
    }
    function down(y, from = 0, to = Math.floor(y.length / over)) { // or only samples `from` up to `to`
      const x = new Float32Array(to - from);
      for (let n = 0; n < x.length; n++) {
        let s = 0;
        const c = (from + n) * over, a = Math.max(0, c - HALF), b = Math.min(y.length - 1, c + HALF);
        for (let m = a; m <= b; m++) s += y[m] * FIR[c - m + HALF];
        x[n] = s;
      }
      return x;
    }
    return { up, down };
  }
  const made = {};
  const at = (over) => ({ ...(made[over] ??= resampler(over)), at }); // the same, for another rate
  const { up, down } = at(OVER);

  // ---- listening chain: simple speaker-style EQ, then loudness matching ----
  function biquad(x, b0, b1, b2, a1, a2) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
    }
  }
  function rbj(x, type, f, q, db) {
    const w = (2 * Math.PI * f) / RATE, c = Math.cos(w), al = Math.sin(w) / 2 / q, A = Math.pow(10, (db || 0) / 40);
    let b, a;
    if (type === "lp") { b = [(1 - c) / 2, 1 - c, (1 - c) / 2]; a = [1 + al, -2 * c, 1 - al]; }
    else if (type === "hp") { b = [(1 + c) / 2, -1 - c, (1 + c) / 2]; a = [1 + al, -2 * c, 1 - al]; }
    else { b = [1 + al * A, -2 * c, 1 - al * A]; a = [1 + al / A, -2 * c, 1 - al / A]; }
    biquad(x, b[0] / a[0], b[1] / a[0], b[2] / a[0], a[1] / a[0], a[2] / a[0]);
  }
  function eq(x) { // in place
    rbj(x, "hp", 80, 0.7071); rbj(x, "bell", 110, 1, 3); rbj(x, "bell", 450, 0.8, -3); rbj(x, "bell", 2600, 1, 5);
    rbj(x, "lp", 4800, 0.5412); rbj(x, "lp", 4800, 1.3066);
    return x;
  }
  const FADE = 480, TAIL = 4800; // a riff eases in over 10 ms and out over 100, so it loops without a click
  function ease(x) {
    const n = x.length;
    for (let i = 0; i < FADE; i++) x[i] *= i / FADE;
    for (let i = 0; i < TAIL; i++) x[n - 1 - i] *= i / TAIL;
    return x;
  }
  const speaker = (volts) => ease(eq(Float64Array.from(volts)));
  // The same filter as an impulse response: what it answers to a single click. A tenth of a second holds all of it.
  const speakerIR = () => { const x = new Float64Array(RATE / 10); x[0] = 1; return Float32Array.from(eq(x)); };
  function loudness(x) { // LUFS (ITU-R BS.1770), 48 kHz mono
    const y = Float64Array.from(x), n = 0.4 * RATE, p = [];
    biquad(y, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585);
    biquad(y, 1, -2, 1, -1.99004745483398, 0.99007225036621);
    for (let i = 0; i + n < y.length; i += n / 4) {
      let s = 0;
      for (let k = i; k < i + n; k++) s += y[k] * y[k];
      p.push(s / n + 1e-12);
    }
    const db = (v) => -0.691 + 10 * Math.log10(v), mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    const loud = p.filter((v) => db(v) > -70);
    if (!loud.length) return -70;
    const gate = db(mean(loud)) - 10;
    return db(mean(loud.filter((v) => db(v) > gate)));
  }

    /* Rendering a long riff in slices, side by side on several cores: each slice starts WARM seconds early, from the same
     input, so the circuit's capacitors have charged and discharged into the same state they'd be in had it played all
     along. Half a second is plenty for any circuit in the course (tests/test_blocks.py checks every lesson's). AHEAD
     samples past the end let the resampling filter see what comes next. */
  const WARM = 0.5, AHEAD = 64;
  function slices(length, count) {
    const size = Math.ceil(length / count), out = [];
    for (let from = 0; from < length; from += size) out.push({ from, to: Math.min(length, from + size) });
    return out;
  }
  function sliceOf(input, { from, to }, align = 1) { // the samples a slice plays: its run-up, itself, and a little after
    // align: its run-up starts on a whole number of these (one cycle of the wall's wave, for an amp run from the wall)
    const a = Math.max(0, Math.floor((from - Math.round(WARM * RATE)) / align) * align), b = Math.min(input.length, to + AHEAD);
    return { x: input.subarray(a, b), skip: from - a, since: a / RATE }; // since: how many seconds in it starts
  }
  function master(out, target) { // the speaker, then one gain to the target loudness (in LUFS) without clipping
    const x = speaker(out), level = loudness(x);
    let g = Math.pow(10, (target - level) / 20), top = 0;
    for (const v of x) top = Math.max(top, Math.abs(v));
    g = Math.min(g, 0.97 / top);
    return { audio: Float32Array.from(x, (v) => v * g), level }; // level: how loud it really is
  }

  /* Playing a sound through an impulse response (a speaker cabinet's, say), by Fourier transform: what the browser's
     ConvolverNode does as it plays, for working out how loud the result will be. */
  function fft(re, im) { // in place; the length is a power of two
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half, c = cos[k * step], s = sin[k * step], x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
    }
  }
  function convolve(x, ir) { // as long as x: what rings on past its end is dropped
    let size = 1024;
    while (size < 4 * ir.length) size *= 2;
    const hop = size - ir.length + 1, out = new Float64Array(x.length), A = new Float64Array(size), B = new Float64Array(size), re = new Float64Array(size), im = new Float64Array(size);
    A.set(ir); fft(A, B);
    for (let at = 0; at < x.length; at += 2 * hop) { // two blocks at a time, one as the real part and one as the imaginary
      re.fill(0); im.fill(0);
      re.set(x.subarray(at, at + hop)); im.set(x.subarray(at + hop, at + 2 * hop));
      fft(re, im);
      for (let i = 0; i < size; i++) { const a = re[i] * A[i] - im[i] * B[i], b = re[i] * B[i] + im[i] * A[i]; re[i] = b; im[i] = a; } // swapped, so a second forward transform undoes the first
      fft(re, im);
      for (let i = 0; i < size; i++) {
        if (at + i < out.length) out[at + i] += im[i] / size;
        if (at + hop + i < out.length) out[at + hop + i] += re[i] / size;
      }
    }
    return out;
  }
  const mean = (x) => { let s = 0; for (const v of x) s += v; return s / (x.length || 1); };
  /* How to play a riff's raw volts through a cabinet at the usual loudness: take off `dc`, then multiply by `gain`, which
     never lets it clip. `level` is how loud it really is, in LUFS. */
  function matched(volts, ir, target) {
    const dc = mean(volts), eased = ease(Float64Array.from(volts, (v) => v - dc)), x = ir ? convolve(eased, ir) : eased, level = loudness(x);
    let top = 1e-9;
    for (const v of x) top = Math.max(top, Math.abs(v));
    return { dc, level, gain: Math.min(Math.pow(10, (target - level) / 20), 0.97 / top) };
  }
  /* A new version against the one playing, over the same notes and through the usual speaker filter: the energy of each, and
     the new one's peak, filtered or not (there may be no cabinet). Then, from any number of those, the gain that makes it as loud, and leaves room for its peaks. */
  function compare(volts, was) {
    const hear = (x) => { const dc = mean(x), y = eq(Float64Array.from(x, (v) => v - dc)); let s = 0, top = 0; for (const v of x) top = Math.max(top, Math.abs(v - dc)); for (const v of y) { s += v * v; top = Math.max(top, Math.abs(v)); } return [s, top]; };
    const [now, top] = hear(volts), [then] = hear(was.volts);
    return { now, then, top, n: volts.length };
  }
  function evenly(parts, gain, target) {
    const sum = (k) => parts.reduce((s, p) => s + p[k], 0);
    // A gap between notes says nothing about loudness, so each side gets a floor: a sixtieth of the usual level, in the old
    // version's volts. In a gap that keeps the old gain, and next to real notes it hardly counts.
    const floor = sum("n") * (Math.pow(10, target / 20) / 60 / gain) ** 2;
    return Math.min(gain * Math.sqrt((sum("then") + floor) / (sum("now") + floor)), 0.95 / Math.max(1e-9, ...parts.map((p) => p.top)));
  }
  /* The same as `matched` for a new version of which only a little has been worked out: near enough until the rest is. It should sound as loud
     as the version playing did over the same notes, `was` (its volts, dc and gain), through the usual speaker filter. */
  function likely(volts, was, target) {
    const here = mean(volts), heard = compare(volts, was), gain = evenly([heard], was.gain, target);
    // Its steady voltage is the old one's, unless it has plainly moved (listening inside a circuit, at a tube's plate): so few
    // notes don't average to nothing, so a shift smaller than the notes themselves means nothing.
    const before = mean(was.volts), swing = (x, m) => x.reduce((a, v) => Math.max(a, Math.abs(v - m)), 0), shift = here - before;
    const dc = was.dc + (Math.abs(shift) > swing(volts, here) + swing(was.volts, before) ? shift : 0);
    return { heard, dc, gain, level: target - 20 * Math.log10(gain) };
  }

  const api = { AHEAD, filter: rbj, speakerIR, convolve, matched, likely, compare, evenly, FADE, TAIL, RATE, OVER, WARM, speaker, loudness, up, down, at, slices, sliceOf, master };
  if (typeof module !== "undefined") module.exports = api; else root.Sound = api;
})(typeof self !== "undefined" ? self : this);
