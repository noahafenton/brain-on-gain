"""The whole amp (circuits/whole-amp): a Deluxe Reverb's normal channel from guitar to speaker, with its feedback loop.
Held against ngspice, and against what the lesson says about it: the feedback is negative as Fender wired it, and the
power tubes are the first stage to break up."""
import copy
import json
import subprocess

import numpy as np
import pytest

from engine import circuit
from engine.sim import ROOT
from tests.test_tubes import sound

AMP = circuit.load("whole-amp")


def gains(doc, settings, freqs=(400, 1000, 3000)):
    script = ("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(C.response(j.doc,j.settings,j.freqs)))})")
    done = subprocess.run(["node", "-e", script], input=json.dumps({"doc": circuit.for_browser(doc), "settings": settings, "freqs": list(freqs)}),
                          text=True, capture_output=True, check=True, cwd=ROOT)
    return np.array(json.loads(done.stdout))


def test_switching_the_whole_amp_on_matches_ngspice():
    """From cold: the supply charging and every stage coming up to its resting point, in both simulators."""
    from tests.test_transformers import scope_run
    points = ("bplus", "b2", "b3", "b4", "a1p", "pa", "kk", "a1")
    got, want = scope_run(AMP, {}, 1.0, "wa_on", points=points)
    for p in points:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p


@pytest.mark.parametrize("level", (0.1, 2))  # clean, and with the power tubes breaking up
def test_the_whole_amp_sounds_like_ngspice(level):
    error, peak = sound(AMP, level, f"wa_sound_{level}", probe="spk")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


def test_the_feedback_is_negative_as_fender_wired_it():
    with_loop, without = gains(AMP, {}), gains(AMP, {"RNF": 1e9})
    cut = 20 * np.log10(without / with_loop)
    assert np.all((2.5 < cut) & (cut < 5)), cut  # light feedback: a few dB
    backwards = copy.deepcopy(AMP)
    backwards["parts"]["OT"]["pins"][4:] = ["gnd", "spk"]  # the secondary connected the wrong way round
    added = 20 * np.log10(gains(backwards, {}) / without)
    assert np.all(added > 3), added  # now it adds: the lesson's "about 6 dB louder"


def test_the_power_tubes_break_up_first():
    """With the volume on 6, the power tubes' grids swing past their bias while the phase inverter and preamp still have room."""
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "const r=K.trace(j.doc,j.settings,{seconds:.15,tone:400},.2);const out={};"
              "for(const p of j.points){const w=r.waves[p].subarray(r.waves[p].length-240);out[p]=[Math.min(...w),Math.max(...w)]}"
              "process.stdout.write(JSON.stringify(out))})")
    def swings(volume):
        job = {"doc": circuit.for_browser(AMP), "settings": {"VOLUME": volume}, "points": ["xa", "pa", "a2p"]}
        done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
        return {p: (hi - lo) / 2 for p, (lo, hi) in json.loads(done.stdout).items()}
    at5, at6 = swings(0.5), swings(0.6)
    assert at5["xa"] < 39 < at6["xa"]  # past the bias between 5 and 6, as the lesson says
    assert at6["pa"] < 60 and at6["a2p"] < 15  # the phase inverter and second stage are still well inside their swing
