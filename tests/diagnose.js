// Runs site/diagnose.js for the tests. Reads { job, doc, drawing, skip, faults, seed } on stdin.
const D = require("../site/diagnose.js"), C = require("../site/circuit.js"), F = require("../site/faults.js");
const j = JSON.parse(require("fs").readFileSync(0, "utf8")), points = D.points(j.doc, j.drawing, j.skip || []);
const jobs = {
  // the quick voltages beside the full simulation's, working and with each fault
  check() {
    const ready = D.prepare(j.doc, points);
    const full = (parts) => { const op = C.operating({ ...j.doc, parts }, {}); return ready.nodes.map((n, i) => (op[n] ?? 0) * ready.pull[i]); };
    return { ids: ready.nodes, sd: ready.points.map((p) => p.sd), quick: ready.volts, full: full(j.doc.parts),
             faults: (j.faults || []).map((f) => ({ fault: f, quick: D.predict(ready, f), full: full(F.apply(j.doc.parts, f)) })) };
  },
  // amps with every part a little off: healthy ones, then ones with a random fault, every point measured
  hide() {
    const ready = D.prepare(j.doc, points), tried = D.tryAll(ready), next = D.random(j.seed);
    const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
    const amp = () => { const k = Math.exp(0.06 * normal()); return { ...ready, doc: { ...ready.doc, parts: D.vary(ready.doc.parts, normal) }, curve: ready.curve && ready.curve.map(([a, v]) => [a * k, v * k]) }; };
    const read = (volts) => Object.fromEntries(points.map((p, i) => [p.id, +(volts[i] * (1 + 0.005 * normal())).toPrecision(3)]));
    const healthy = { good: 0, near: 0, unclear: 0, fault: 0 };
    for (let i = 0; i < 500; i++) { const a = amp(), op = D.rest(a.doc.parts, a.sup, a.curve); healthy[D.judge(ready, tried, read(ready.nodes.map((n, k) => op[n] * ready.pull[k]))).verdict]++; }
    const kinds = new Map();
    for (const f of tried) { const k = [f.part, f.fault, f.winding].join(); kinds.set(k, [...(kinds.get(k) || []), f]); }
    let seen = 0, found = 0, listed = 0; const missed = [];
    for (const degrees of [...kinds.values()].flatMap((k) => [k, k, k])) { // each three times, at different degrees
      const [lo, hi] = [degrees[0].value, degrees.at(-1).value], f = { ...degrees[0] };
      if (degrees.length > 1) f.value = lo * hi > 0 ? lo * Math.pow(hi / lo, next()) : lo + (hi - lo) * next(); // anywhere between, not only the degrees tried
      const plain = D.predict(ready, f), volts = D.predict(amp(), f);
      if (!plain || !volts || !points.some((_, i) => Math.abs(plain[i] - ready.volts[i]) > 3.5 * ready.points[i].sd)) continue; // too mild to notice
      seen++;
      const got = D.judge(ready, tried, read(volts));
      if (got.verdict === "fault" && got.faults.some((x) => x.part === f.part)) { found++; listed += got.faults.length; } else missed.push(`${f.part} ${f.fault} ${f.value ?? ""}: ${got.verdict}`);
    }
    return { healthy, seen, found, listed: listed / found, missed };
  },
  // what it says about particular readings
  judge() {
    const ready = D.prepare(j.doc, points, { wall: j.wall }), tried = D.tryAll(ready);
    return j.cases.map((c) => { const r = D.judge(ready, tried, c); return { verdict: r.verdict, points: r.points, parts: r.faults.map((f) => f.part), next: r.next?.id ?? null, volts: Object.fromEntries(ready.points.map((p) => [p.id, p.volts])) }; });
  },
};
process.stdout.write(JSON.stringify(jobs[j.job]()));
