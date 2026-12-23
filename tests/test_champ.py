"""The 5F1 Champ (circuits/champ): one 12AX7, one single-ended 6V6 in class A, a 5Y3GT supply. Held against ngspice,
against the voltages Fender's 5F1 layout marks, and against what the lesson says about it: the feedback is negative,
the 6V6 never cuts off at moderate volume, and a gently played single-ended stage's distortion is mostly second
harmonic."""
import json
import subprocess

import numpy as np
import pytest

from engine import circuit
from engine.sim import ROOT
from tests.test_transformers import scope_run
from tests.test_tubes import sound
from tests.test_whole_amp import gains

CHAMP = circuit.load("champ")


def node(script, job):
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def resting():
    return node("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>"
                "process.stdout.write(JSON.stringify(C.operating(JSON.parse(t),{}))))", circuit.for_browser(CHAMP))


def test_it_rests_near_the_voltages_fenders_layout_marks():
    op = resting()
    # Fender's 5F1 layout (K-EE): +360, +295 and +250 V, "values shown + or - 20%". The power transformer's winding
    # resistances are a guess (Hammond doesn't publish them), and the model runs high, so hold it to Fender's 20%.
    for point, marked in (("bplus", 360), ("b2", 295), ("b3", 250)):
        assert op[point] == pytest.approx(marked, rel=.2), point
    assert op["k3"] == pytest.approx(19, rel=.12)  # the 6V6's cathode: about 40 mA through 470 ohms
    for plate in ("a1", "a2"):  # Koren's 12AX7 draws a little less than a real one at 1.5k, so its plates sit higher
        assert op[plate] == pytest.approx(165, rel=.25), plate
    assert op["k1"] == pytest.approx(1.65, rel=.2)


def test_switching_it_on_matches_ngspice():
    points = ("bplus", "b2", "b3", "a1", "a2", "a3", "k3")
    got, want = scope_run(CHAMP, {}, 1.0, "champ_on", points=points)
    for p in points:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p


@pytest.mark.parametrize("level", (0.05, 1))  # clean, and flat out
def test_it_sounds_like_ngspice(level):
    error, peak = sound(CHAMP, level, f"champ_sound_{level}", probe="spk")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


def test_the_first_stage_is_unbypassed():
    """Fender's 5F1 has no capacitor across V1a's 1500 ohms, so the stage gains about 30, not the 60 a bypassed one would."""
    assert "CK1" not in CHAMP["parts"] and CHAMP["parts"]["RK1"]["pins"] == ["k1", "gnd"]
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{"
              "const f=K.env(JSON.parse(t),{},null,{}).funcs;process.stdout.write(JSON.stringify(f.ratio(1000,'a1')/f.ratio(1000,'gi')))})")
    assert node(script, circuit.for_browser(CHAMP)) == pytest.approx(30, rel=.15)


def test_the_biggest_filter_capacitor_is_at_the_rectifier():
    """Fender's 5F1 schematic (K-EE): 16 µF at the rectifier, then 8 µF for the screen and 8 µF for the preamp."""
    parts = CHAMP["parts"]
    assert [(parts[c]["pins"][0], parts[c]["value"]) for c in ("CF1", "CF2", "CF3")] == [
        ("bplus", "16u"), ("b2", "8u"), ("b3", "8u")]


def test_the_transformer_is_on_its_8000_ohm_tap():
    """Hammond's 1750C drawing: 255.84 ohms red to brown (5000 ohm tap) plus 73.89 brown to blue gives red to blue."""
    assert CHAMP["parts"]["OT"]["model"] == "1750C"
    assert circuit.transformer("1750C")["windings"]["primary"]["ohms"] == pytest.approx(255.84 + 73.89)


def test_the_feedback_is_negative():
    cut = 20 * np.log10(gains(CHAMP, {"RNF": 1e9}) / gains(CHAMP, {}))
    assert np.all((3 < cut) & (cut < 8)), cut


def scope(settings, show=("spk", "g3", "k3")):
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "const sc={seconds:.15,tone:400,show:j.show};const f=K.env(j.doc,j.settings,null,{scope:sc,input_volts:.2}).funcs;"
              "process.stdout.write(JSON.stringify({h:[1,2,3].map(n=>f.partial('spk',n)),g:[f.low('g3'),f.high('g3')],bias:f.dc('k3')}))})")
    return node(script, {"doc": circuit.for_browser(CHAMP), "settings": settings, "show": list(show)})


def test_played_gently_its_distortion_is_mostly_second_harmonic():
    got = scope({"VOLUME": .25})
    h1, h2, h3 = got["h"]
    assert h2 > 2 * h3 and h2 < .05 * h1


def test_at_moderate_volume_the_power_tube_never_cuts_off():
    got = scope({"VOLUME": .5})
    assert max(-got["g"][0], got["g"][1]) < got["bias"]  # the grid swings less than the cathode's bias either way


def test_partial_finds_the_harmonics_of_a_known_wave():
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "const f=K.env(j.doc,{},null,{scope:{seconds:.15,tone:400,show:['guitar']},input_volts:.2}).funcs;"
              "process.stdout.write(JSON.stringify([1,2,3].map(n=>f.partial('guitar',n))))})")
    h1, h2, h3 = node(script, {"doc": circuit.for_browser(CHAMP)})
    assert h1 == pytest.approx(.2, rel=1e-3) and h2 < 1e-6 and h3 < 1e-6  # the input itself: a pure 0.2 V tone
