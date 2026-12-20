"""The 5E3 tweed Deluxe (circuits/tweed-deluxe): two channels on a 12AY7 with their volumes wired together, one tone
knob, a cathodyne phase inverter and a cathode-biased 6V6 pair with no feedback. Held against ngspice, against the
voltages builders list as typical, and against what the lesson says about it."""
import json
import subprocess

import numpy as np
import pytest

from engine import circuit
from engine.sim import ROOT
from tests.test_transformers import scope_run
from tests.test_tubes import sound
from tests.test_whole_amp import gains

DELUXE = circuit.load("tweed-deluxe")


def node(script, job):
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def test_it_rests_near_the_voltages_builders_list():
    op = node("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>"
              "process.stdout.write(JSON.stringify(C.operating(JSON.parse(t),{}))))", circuit.for_browser(DELUXE))
    for point, typical in (("bplus", 370), ("b2", 318), ("a5", 362), ("a6", 362), ("kc", 20)):
        assert op[point] == pytest.approx(typical, rel=.1), point
    assert op["kp"] == pytest.approx(op["kt"] + 1.5e3 * (op["kt"] / 56e3), rel=.02)  # the cathodyne's bias resistor
    assert 40 < op["kp"] < 70  # the phase inverter's cathode, "50-70 V" by builders' meters


def test_switching_it_on_matches_ngspice():
    points = ("bplus", "b2", "b3", "an", "a2", "pa", "kp", "a5", "kc")
    got, want = scope_run(DELUXE, {}, 1.0, "deluxe_on", points=points)
    for p in points:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p


@pytest.mark.parametrize("level", (0.05, 1))  # clean, and flat out
def test_it_sounds_like_ngspice(level):
    error, peak = sound(DELUXE, level, f"deluxe_sound_{level}", probe="spk")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


def test_the_idle_bright_volume_loads_the_normal_channel():
    """Down, it drags the Normal channel down; all the way up, the Bright stage loads it again."""
    level = {v: 20 * np.log10(gains(DELUXE, {"VOLN": .3, "VOLB": v}, (1000,))[0]) for v in (.2, .8, 1)}
    assert level[.8] > level[.2] + 5 and level[.8] > level[1] + 3, level


def test_the_tone_knob_cuts_one_way_and_boosts_the_other():
    down, mid, up = (gains(DELUXE, {"VOLN": .3, "TONE": t}, (100, 5000)) for t in (0, .5, 1))
    assert down[1] / down[0] < mid[1] / mid[0] < up[1] / up[0]
    assert 20 * np.log10(up[1] / down[1]) > 6


def test_the_cathodyne_makes_two_equal_opposite_copies():
    script = ("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(['pa','kp','gp'].map(n=>C.response(j,{VOLN:.3},[1000],n)[0])))})")
    pa, kp, gp = node(script, circuit.for_browser(DELUXE))
    assert pa == pytest.approx(kp, rel=.05) and .85 < pa / gp < 1


def test_flat_out_the_shared_cathode_climbs():
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "const sc={seconds:.5,tone:400,show:['kc']};const f=K.env(j,{VOLN:1,VOLB:1},{VOLN:.1},{scope:sc,input_volts:.2}).funcs;"
              "process.stdout.write(JSON.stringify([f.avg('kc'),f.avg('kc','compare')]))})")
    loud, quiet = node(script, circuit.for_browser(DELUXE))
    assert loud > quiet + 3  # class AB: the pair draws more together when pushed, and biases itself colder
