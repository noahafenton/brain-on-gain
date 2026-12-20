"""The 1960 Vox AC15's Normal channel (circuits/ac15): an EF86, a long-tailed pair with the Top Cut across it, and a
hot cathode-biased EL84 pair with no feedback. Held against ngspice, against the voltages Vox marked, and against
what the lesson says about it."""
import json
import subprocess

import numpy as np
import pytest

from engine import circuit
from engine.sim import ROOT
from tests.test_transformers import scope_run
from tests.test_tubes import sound
from tests.test_whole_amp import gains

AC15 = circuit.load("ac15")


def node(script, job):
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def test_it_rests_near_the_voltages_vox_marked():
    op = node("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>"
              "process.stdout.write(JSON.stringify(C.operating(JSON.parse(t),{}))))", circuit.for_browser(AC15))
    for point, marked in (("bplus", 315), ("a1", 90), ("pa", 220), ("pb", 220), ("a3", 310), ("a4", 310)):
        assert op[point] == pytest.approx(marked, rel=.06), point
    assert 9 < op["kc"] < 13  # "expect about 10 V on the cathode"


def test_switching_it_on_matches_ngspice():
    points = ("res", "bplus", "b1", "b2", "a1", "pa", "a3", "kc")
    got, want = scope_run(AC15, {}, 1.0, "ac15_on", points=points)
    for p in points:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p


@pytest.mark.parametrize("level", (0.05, 1))  # clean, and flat out
def test_it_sounds_like_ngspice(level):
    error, peak = sound(AC15, level, f"ac15_sound_{level}", probe="spk")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


def test_the_ef86_gains_as_its_datasheet_says():
    script = ("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(['a1','g1'].map(n=>C.response(j,{},[1000],n)[0])))})")
    a1, g1 = node(script, circuit.for_browser(AC15))
    assert a1 / g1 == pytest.approx(188, rel=.05)  # Philips' table, for 220k, 1M and 2.2k


def test_brilliance_takes_away_the_lows():
    off, on = (gains(AC15, {"SBR": v}, (100, 1000, 5000)) for v in (1, 1e9))
    db = 20 * np.log10(on / off)
    assert db[0] < -12 and db[2] > -1, db


def test_the_top_cut_cuts_treble_and_mostly_at_the_top_of_its_turn():
    base, mid, top = (gains(AC15, {"CUT": c}, (1000, 5000)) for c in (0, .5, 1))
    assert 20 * np.log10(top[1] / base[1]) < -12 and 20 * np.log10(mid[1] / base[1]) > -1
    assert 20 * np.log10(top[0] / base[0]) > 20 * np.log10(top[1] / base[1]) + 6  # treble far more than mids


def test_the_long_tailed_pair_makes_two_equal_opposite_copies():
    script = ("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(['pa','pb','pg1'].map(n=>C.response(j,{CUT:0},[1000],n)[0])))})")
    pa, pb, pg1 = node(script, circuit.for_browser(AC15))
    assert pa == pytest.approx(pb, rel=.08) and pa / pg1 > 10


def test_played_moderately_neither_el84_turns_off():
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "const f=K.env(j,{VOL:.15},null,{scope:{seconds:.3,tone:400,show:['ga']},input_volts:.2}).funcs;"
              "process.stdout.write(JSON.stringify([f.low('ga'),f.high('ga'),f.avg('kc')]))})")
    low, high, bias = node(script, circuit.for_browser(AC15))
    assert max(-low, high) < bias
