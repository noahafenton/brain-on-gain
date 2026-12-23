// Fills in every formula in a lesson, the way the page does, and works out each question's
// textbook answer and the simulator's answer. Reads the lesson's JSON on stdin. Given a bench's JSON
// instead (meter practice or a repair bench, plus its `circuit` and where its `knobs` are), it does the
// same for the "Dig deeper" sections of each task or fault.
const K = require("../site/lessonkit.js");
let text = "";
// "Dig deeper": its text, its table, and each textbook figure it states. `at` gives the formulas' view of
// the circuit with a check's own settings.
function dig(sections, e, at, r) {
  r.checks = [];
  for (const d of sections || []) {
    r.text["deeper: " + d.title] = K.fill(d.text, e);
    (d.table?.rows || []).forEach((row, i) => (r.text[`deeper: ${d.title}, row ${i + 1}`] = row.map((c) => K.fill(String(c), e)).join(" | ")));
    for (const c of d.checks || []) {
      const ce = at(c);
      r.checks.push({ title: d.title, claim: K.calc(c.claim, ce), sim: K.calc(c.sim, ce), agree: c.agree ?? 0.05 });
    }
  }
}
function bench(j) {
  return (j.tasks || j.faults).map((item, i) => {
    const r = { id: item.part || "task " + (i + 1), text: {} }, fault = item.fault ? item : null, knobs = j.knobs || {};
    const at = (c) => { const set = { ...knobs, ...c.set }; return K.bench(j.circuit, set, fault, { ...set, ...c.compare }); };
    try { dig(item.deeper, at({}), at, r); } catch (err) { r.error = String(err.message || err); }
    return r;
  });
}
process.stdin.on("data", (d) => (text += d)).on("end", () => {
  const lesson = JSON.parse(text);
  if (!lesson.steps) return process.stdout.write(JSON.stringify(bench(lesson)));
  const doc = lesson.circuit, report = [];
  let settings = {};
  for (const step of lesson.steps) {
    settings = { ...settings, ...(step.set || {}) };
    const c = step.compare || {};
    const compare = c.stock ? {} : c.settings ? { ...settings, ...c.settings } : null;
    const extra = { input_volts: lesson.input_volts, tone: step.tone ?? lesson.tone, scope: step.scope ?? lesson.scope };
    const e = K.env(doc, settings, compare, extra), r = { id: step.id, text: {} };
    try {
      for (const key of ["lead", "now", "try"]) if (step[key]) r.text[key] = K.fill(step[key], e);
      for (const part of step.after || []) r.text[part.title] = K.fill(part.text, e);
      dig(step.deeper, e, (c) => {
        const set = { ...settings, ...c.set };
        return K.env(doc, set, c.compare && Object.keys(c.compare).length ? { ...set, ...c.compare } : compare, extra);
      }, r);
      for (const { question: q } of step.deeper || []) {
        if (!q) continue;
        const qe = K.env(doc, { ...settings, ...(q.set || {}) }, null, extra);
        const answer = K.calc(q.answer, qe), check = K.calc(q.check, qe);
        qe.vars.answer = answer; qe.vars.check = check;
        r.question = { ask: K.fill(q.ask, qe), answer, check, agree: q.agree ?? 0.15, explain: K.fill(q.explain, qe) };
      }
    } catch (err) { r.error = String(err.message || err); }
    report.push(r);
  }
  process.stdout.write(JSON.stringify(report));
});
