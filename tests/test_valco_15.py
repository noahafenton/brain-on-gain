"""The 15-watt amp after a Gretsch 6159 (circuits/valco-15): its tremolo channel, tremolo and paraphase inverter in front
of a pair of 6V6s. Held against ngspice, against voltages from a real 6159, and to the tremolo it should make."""
import copy
import json
import subprocess

import numpy as np
import pytest

from engine import circuit
from engine.sim import ROOT
from tests.test_circuit_file import browser
from tests.test_transformers import scope_run
from tests.test_tubes import dry, sound

AMP = circuit.load("valco-15")
RATE = 48000


def node(script, job):
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def operating(doc):
    return node("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>"
                "process.stdout.write(JSON.stringify(C.operating(JSON.parse(t),{}))))", circuit.for_browser(doc))


def test_the_preamp_rests_where_a_real_6159s_does():
    """At the 6159's 340 V, held steady. Plates and cathodes as a repairer measured them in a real one
    (el34world.com/Forum/index.php?topic=25897.0), except V1a's cathode, which is the schematic's 2.8 V. The schematic
    marks V1b's and V3's plates about 100 V lower than either the real amp or the model."""
    doc = copy.deepcopy(AMP)
    keep = {"IN": doc["parts"]["IN"], "HV": {"kind": "source", "value": 340, "pins": ["b3", "gnd"]}}
    supply = ("IN", "WALL", "PT", "RECT", "CF1", "CF2", "CF3", "RD5", "RD6", "OT", "SPK", "V4", "V5", "RKC", "CKC", "RSA", "RSB")
    doc = {"title": "preamp", "output": "pa", "parts": {**keep, **{k: p for k, p in doc["parts"].items() if k not in supply}}}
    op = operating(circuit.check(doc))
    for point, real in (("a1", 286), ("k1", 2.8), ("a2", 202), ("k2", 1.68), ("pa", 172), ("kp", 1.5), ("pb", 206), ("kq", 1.98)):
        assert op[point] == pytest.approx(real, rel=.11), point


def test_switching_it_on_matches_ngspice():
    points = ("bplus", "b3", "k1", "a2", "pa", "pb", "a5", "kc")
    got, want = scope_run(AMP, {}, 1.0, "valco_on", points=points)
    for p in points:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p


@pytest.mark.parametrize("level", (0.05, 1))  # clean, and flat out
def test_it_sounds_like_ngspice(level):
    error, peak = sound(AMP, level, f"valco_sound_{level}", probe="spk")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


def tremolo(settings):
    """(how far the level swings in dB, how many times a second), from two seconds of a steady tone."""
    x = .03 * np.sin(2 * np.pi * 400 * np.arange(2 * RATE) / RATE)
    y = np.array(browser({"doc": circuit.for_browser(AMP), "settings": settings, "input": list(x), "blocks": True})["out"])
    level = y[RATE // 10:].reshape(-1, 480).std(axis=1)  # 10 ms at a time
    wave = level - level.mean()
    rises = np.flatnonzero((wave[1:] > 0) & (wave[:-1] <= 0))
    rate = 100 * (len(rises) - 1) / (rises[-1] - rises[0]) if len(rises) > 1 else 0
    return 20 * np.log10(level.max() / level.min()), rate


def test_the_depth_knob_goes_from_nothing_to_deep():
    swing = [tremolo({"DEPTH": d})[0] for d in (0, .5, 1)]
    assert swing[0] < .5 and 5 < swing[1] < 15 and swing[2] > 20, swing


def test_the_speed_knob_sets_the_speed():
    slow, fast = (tremolo({"DEPTH": .5, "SPEED": s})[1] for s in (0, 1))
    assert 3 < slow < 5 and 6 < fast < 9, (slow, fast)


def test_the_tremolo_keeps_time_across_slices():
    """The page plays a riff in slices, side by side. Each must start where the tremolo has swung to by then."""
    script = """const C = require("./site/circuit.js"), S = require("./site/sound.js"); let t = "";
    process.stdin.on("data", (d) => (t += d)).on("end", () => {
      const j = JSON.parse(t), x = Float32Array.from(j.input), whole = C.play(j.doc, j.settings, x, S.RATE, S.OVER, S).out, joined = new Float32Array(x.length);
      for (const p of S.slices(x.length, 3)) {
        const { x: y, skip, since } = S.sliceOf(x, p, C.mainsPeriod(j.doc, S.RATE));
        joined.set(C.play(j.doc, j.settings, y, S.RATE, S.OVER, S, null, "", [], since).out.subarray(skip, skip + p.to - p.from), p.from);
      }
      process.stdout.write(JSON.stringify([Array.from(whole), Array.from(joined)]));
    });"""
    x = dry("lead")[: int(2.5 * RATE)]
    whole, joined = map(np.array, node(script, {"doc": circuit.for_browser(AMP), "settings": {"DEPTH": 1}, "input": list(map(float, x * .2 / abs(x).max()))}))
    skip = int(.05 * RATE)
    assert np.std(joined[skip:] - whole[skip:]) < .005 * np.std(whole[skip:])


def test_free_running_needs_an_amp_on_the_wall():
    with pytest.raises(circuit.CircuitError, match="free_running"):
        circuit.check({**circuit.load("tone-stack"), "free_running": True})
