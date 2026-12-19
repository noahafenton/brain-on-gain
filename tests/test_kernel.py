"""The WebAssembly kernel (kernel/kernel.c, built into site/kernel-wasm.js by kernel/build.sh) runs the solver's
per-step loop in place of the JavaScript in site/circuit.js. It's the same solver: every circuit here is solved both
ways and the answers held to rounding. Only its maths library differs (musl's, in place of the browser's Math), so the
answers agree to about a millionth of a millionth, not bit for bit."""
import hashlib
import json
import re
import subprocess

import pytest

from engine import circuit
from tests.test_blocks import settings
from tests.test_circuit_file import ROOT
from tests.test_tubes import dry

RATE = 48000
CIRCUITS = sorted(p.parent.name for p in (ROOT / "circuits").glob("*/circuit.yaml"))

BOTH = """const C = require("./site/circuit.js"), S = require("./site/sound.js");
const mod = new WebAssembly.Module(Buffer.from(require("./site/kernel-wasm.js"), "base64"));
let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => {
  const job = JSON.parse(t), x = Float64Array.from(job.input), got = {};
  for (const mode of ["js", "wasm"]) {
    const k = C.useKernel(mode === "js" ? null : mod);
    const r = C.run(job.doc, job.settings, x, S.RATE, S.OVER, S);
    got[mode] = { out: Array.from(r.out), iterations: r.iterations, kernel: k ? k.exports.counted_iterations() : 0 };
  }
  process.stdout.write(JSON.stringify(got));
});"""


def both(doc, setting, x):
    done = subprocess.run(["node", "-e", BOTH], input=json.dumps({"doc": doc, "settings": setting, "input": list(map(float, x))}),
                          text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


@pytest.mark.parametrize("name", CIRCUITS)
def test_the_kernel_solves_every_circuit_as_the_javascript_does(name):
    doc = circuit.load(name)
    got = both(circuit.for_browser(doc), settings(doc), dry("lead")[: int(.1 * RATE)])
    js, wasm = got["js"]["out"], got["wasm"]["out"]
    assert got["wasm"]["kernel"] > 0 or got["js"]["iterations"] == 0, "the kernel didn't run"  # (a linear circuit has no Newton)
    assert len(js) == len(wasm)
    scale = max(1e-9, max(map(abs, js)))
    assert max(abs(a - b) for a, b in zip(js, wasm)) < 1e-6 * scale


MATHS = """const C = require("./site/circuit.js");
const f = C.useKernel(new WebAssembly.Module(Buffer.from(require("./site/kernel-wasm.js"), "base64"))).exports.math_test;
const ulp = (a, b) => (a === b ? 0 : Math.abs(a - b) / (Math.max(Math.abs(a), Math.abs(b)) * 2 ** -52));
const worst = [0, 0, 0, 0, 0, 0]; let seed = 1;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let i = 0; i < 100000; i++) {
  const x = (random() * 2 - 1) * 10 ** (random() * 8 - 5), p = Math.abs(x) * 50;
  const pairs = [[f(0, x, 0), Math.exp(x)], [f(1, p, 0), Math.log(p)], [f(2, Math.abs(x), 0), Math.log1p(Math.abs(x))],
                 [f(3, p, 1.43), Math.pow(p, 1.43)], [f(4, x, 0), Math.atan(x)], [f(5, x, 0), Math.tanh(x)]];
  pairs.forEach(([a, b], k) => { if (isFinite(b)) worst[k] = Math.max(worst[k], ulp(a, b)); });
}
process.stdout.write(JSON.stringify(worst));"""


def test_the_kernels_maths_matches_javascripts_to_rounding():
    worst = dict(zip(["exp", "log", "log1p", "pow", "atan", "tanh"],
                     json.loads(subprocess.run(["node", "-e", MATHS], text=True, capture_output=True, check=True, cwd=ROOT).stdout)))
    assert all(worst[f] <= 2 for f in ["exp", "log", "log1p", "atan"]), worst
    assert worst["tanh"] <= 4 and worst["pow"] <= 32, worst  # pow through the logarithm; tanh through exp


def test_the_built_kernel_is_from_the_current_source():
    """site/kernel-wasm.js names the kernel.c it was built from. Change kernel.c, run kernel/build.sh."""
    built = re.search(r"Source ([0-9a-f]{16})", (ROOT / "site" / "kernel-wasm.js").read_text()).group(1)
    assert built == hashlib.sha256((ROOT / "kernel" / "kernel.c").read_bytes()).hexdigest()[:16], "run kernel/build.sh"


def test_every_page_and_worker_that_solves_loads_the_kernel_first():
    for page in (ROOT / "site").glob("*.html"):
        text = page.read_text()
        if '"circuit.js"' in text:
            assert 0 <= text.find('"kernel-wasm.js"') < text.find('"circuit.js"'), page.name
    for worker in (ROOT / "site").glob("*worker*.js"):
        text = worker.read_text()
        if '"circuit.js"' in text:
            assert 0 <= text.find('"kernel-wasm.js"') < text.find('"circuit.js"'), worker.name
