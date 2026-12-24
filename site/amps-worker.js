/* Works out an amp's voltages, then every fault's, off the main thread (site/diagnose.js). */
importScripts("kernel-wasm.js", "circuit.js", "schematic.js", "faults.js", "diagnose.js");
onmessage = ({ data: m }) => {
  try {
    const ready = self.Diagnose.prepare(m.doc, m.points, { wall: m.wall });
    const { points, volts, cov, wall, nominal } = ready; // all that judging needs
    postMessage({ key: m.key, ready: { points, volts, cov, wall, nominal } });
    let shown = 0;
    const tried = self.Diagnose.tryAll(ready, (share) => { if (share - shown >= 0.05) postMessage({ key: m.key, share: shown = share }); });
    postMessage({ key: m.key, tried });
  } catch (e) {
    postMessage({ key: m.key, failed: String(e.message || e) });
  }
};
