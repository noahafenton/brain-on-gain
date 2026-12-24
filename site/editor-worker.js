/* Works out what the editor shows for an amp run from the wall, off the main thread: switching one on and letting it settle
   takes up to a second or so. Circuits on a battery take milliseconds, so the page works those out itself (solveCircuit in
   editor-solve.js, the same code). The page asks for one circuit at a time, and drops any answer it no longer wants. */
importScripts("kernel-wasm.js", "circuit.js", "editor-solve.js");
let doc;
onmessage = async ({ data: m }) => {
  await self.Circuit.ready;
  if (m.doc) doc = m.doc;
  try {
    const result = m.restless ? { restless: self.Circuit.restless(doc, m.settings) } : self.solveCircuit(doc, m.settings, m.freqs);
    postMessage({ id: m.id, ...result });
  } catch (e) { postMessage({ id: m.id, failed: String(e.message || e) }); }
};
