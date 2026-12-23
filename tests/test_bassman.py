"""The 5F6-A tweed Bassman (circuits/bassman): two channels that can be joined with a cord, a cathode follower driving
the tone stack, a long-tailed pair with the feedback and Presence at its foot, and a fixed-biased 6L6GC pair. Held
against ngspice, against the voltages Fender marked, and against what the lesson says about it."""
import json
import subprocess

import numpy as np
import pytest

from engine import circuit
from engine.sim import ROOT
from tests.test_transformers import scope_run
from tests.test_tubes import sound
from tests.test_whole_amp import gains

BASSMAN = circuit.load("bassman")
READ = "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"


def node(script, job):
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def resting(changes):
    return node("const C=require('./site/circuit.js');" + READ + "process.stdout.write(JSON.stringify(C.operating(j.doc,j.changes)))})",
                {"doc": circuit.for_browser(BASSMAN), "changes": changes})


def response(changes, *points):
    """How much of the guitar's 1 kHz is at each point."""
    return node("const C=require('./site/circuit.js');" + READ
                + "process.stdout.write(JSON.stringify(j.points.map(n=>C.response(j.doc,j.changes,[1000],n)[0])))})",
                {"doc": circuit.for_browser(BASSMAN), "changes": changes, "points": points})


def playing(changes, show, *exprs):
    """Formulas from site/lessonkit.js, with a steady 0.2 V, 400 Hz tone going in."""
    script = ("const K=require('./site/lessonkit.js');" + READ
              + "const f=K.env(j.doc,j.changes,null,{scope:{seconds:.3,tone:400,window:[.29,.3],show:j.show},input_volts:.2}).funcs;"
              "process.stdout.write(JSON.stringify(j.exprs.map(([name,...args])=>f[name](...args))))})")
    return node(script, {"doc": circuit.for_browser(BASSMAN), "changes": changes, "show": show, "exprs": exprs})


def db(x):
    return 20 * np.log10(x)


def test_it_rests_near_the_voltages_fender_marked():
    op = resting({})
    for point, marked in (("bplus", 432), ("b2", 430), ("b3", 385), ("b4", 325), ("an", 150), ("ab", 150), ("k1", 2.5),
                          ("a2", 180), ("k2", 1.2), ("cf", 180), ("pa", 235), ("pb", 230), ("xa", -48), ("xb", -48)):
        assert op[point] == pytest.approx(marked, rel=.15), point  # Fender's own "±20%"
    op = resting({"WALL": 117})  # what the drawing says the wall gave
    for point, marked in (("bplus", 432), ("b2", 430), ("b3", 385), ("b4", 325)):
        assert op[point] == pytest.approx(marked, rel=.02), point


def test_the_tail_carries_what_the_plates_draw():
    """Fender's 34 V on these cathodes doesn't fit its own plate voltages (the lesson says so), so check the sum here."""
    op, p = resting({}), {k: circuit.number(BASSMAN["parts"][k]["value"]) for k in ("RPA", "RPB", "RKK", "RTL", "RNF")}
    current = (op["b3"] - op["pa"]) / p["RPA"] + (op["b3"] - op["pb"]) / p["RPB"]
    foot = 1 / (1 / 5e3 + 1 / p["RNF"])
    assert op["kk"] == pytest.approx(current * (p["RKK"] + p["RTL"] + foot), rel=.01)
    fenders = (385 - 235) / p["RPA"] + (385 - 230) / p["RPB"]
    assert fenders * (p["RKK"] + p["RTL"] + foot) > 1.4 * 34 and fenders * (p["RKK"] + p["RTL"]) == pytest.approx(34, rel=.06)


def test_switching_it_on_matches_ngspice():
    points = ("bplus", "b2", "b3", "b4", "an", "a2", "cf", "pa", "kk", "a4")
    got, want = scope_run(BASSMAN, {}, 1.0, "bassman_on", points=points)
    for p in points:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p


@pytest.mark.parametrize("level", (0.05, 1))  # clean, and flat out
def test_it_sounds_like_ngspice(level):
    error, peak = sound(BASSMAN, level, f"bassman_sound_{level}", probe="spk")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


def test_the_bright_channel_and_the_jumper():
    normal, bright, both = (gains(BASSMAN, {"CDN": n, "CDB": b}, (100, 5000)) for n, b in ((1, 1e9), (1e9, 1), (1, 1)))
    assert db(bright[0] / normal[0]) == pytest.approx(0, abs=.3) and db(bright[1] / normal[1]) > 6
    assert db(both[0] / normal[0]) == pytest.approx(6.02, abs=.1)


def test_the_follower_gains_nothing_and_drives_a_load():
    bare = {"CT": 1e-15, "CBS": 1e-15, "MIDDLE": 0, "CM": 1e-4, "VOLN": .4}
    a2, cf = response({**bare, "RT": 1e9}, "a2", "cf")
    a2_loaded, cf_loaded = response({**bare, "RT": 1000}, "a2", "cf")
    assert .97 < cf / a2 < 1
    assert 1000 * ((cf / a2) / (cf_loaded / a2_loaded) - 1) == pytest.approx(379, rel=.03)  # ohms; a plate would be 55k


def test_the_tone_stacks_scoop_is_higher_and_shallower_than_a_blackface_amps():
    f = np.geomspace(100, 3000, 60)
    here = gains(BASSMAN, {"MIDDLE": .5}, f)
    twin = gains(BASSMAN, {"MIDDLE": .5, "RT": 1e5, "CBS": 1e-7, "CM": 47e-9, "BASS.track": 250e3, "MIDDLE.track": 1e4}, f)
    assert f[np.argmin(here)] == pytest.approx(660, rel=.06) and f[np.argmin(twin)] == pytest.approx(400, rel=.06)
    assert db(here[np.argmin(twin)] / twin.min()) > 6


def test_the_long_tailed_pair_makes_two_nearly_equal_copies():
    ga, xa, xb = response({"RNF": 1e9, "PRESENCE": 0}, "ga", "xa", "xb")
    assert xb == pytest.approx(xa, rel=.05) and xa / ga > 20


def test_the_feedback_is_negative_and_presence_lets_go_of_the_treble():
    f = (100, 1000, 5000)
    down, up = (gains(BASSMAN, {"PRESENCE": p}, f) for p in (0, 1))
    cut, cut_up = (gains(BASSMAN, {"PRESENCE": p, "RNF": 1e9}, f) for p in (0, 1))
    assert db(cut[1] / down[1]) > 5                          # feedback holds the gain down
    assert db(up[2] / down[2]) > 6 and abs(db(up[0] / down[0])) < 1
    assert db(cut_up[2] / up[2]) == pytest.approx(0, abs=.3)  # at the top, the loop is as good as gone


def test_it_stays_clean_past_30_watts_and_the_bias_holds_until_the_grids_draw_current():
    ask = (["partial", "spk", 1], ["partial", "spk", 3], ["high", "xa"], ["avg", "xa"])
    clean, loud = (playing({"VOLN": v}, ["xa", "spk"], *ask) for v in (.5, .8))
    assert clean[0] ** 2 / 4 > 30 and clean[1] / clean[0] < .05
    assert clean[2] < 0 and clean[3] == pytest.approx(-48, abs=1)
    assert loud[2] > 0 and loud[3] < -55 and loud[1] / loud[0] > .15


def test_flat_out_the_followers_grid_draws_current():
    a2, cf, b4 = playing({"VOLN": 1, "VOLB": 1, "CDB": 1}, ["a2", "cf", "b4"], ["high", "a2"], ["high", "cf"], ["avg", "b4"])
    assert a2 > cf + .5 and a2 < b4 - 20
