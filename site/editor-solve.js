/* What the editor shows about a circuit: the voltage at every point at rest, and how loud each pitch comes out. Runs on the
   page for circuits on a battery, and in editor-worker.js for amps run from the wall. `idle` is an amp's idle state, so
   whoever plays it, or probes it, needn't work it out again (idleFor and useIdle in circuit.js). */
self.solveCircuit = (doc, settings, freqs) => {
  const C = self.Circuit, op = C.operating(doc, settings), gain = C.response(doc, settings, freqs);
  if (![...Object.values(op), ...gain].every(Number.isFinite)) throw Error("the circuit has no resting state");
  return { op, gain, idle: C.idleFor(doc, settings) };
};
