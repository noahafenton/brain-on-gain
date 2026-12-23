"""Transformers and the wall socket (site/circuit.js against ngspice, which runs the same coupled
coils): a Fender output transformer driving a speaker, and a power supply rectifying the mains."""
import copy

import numpy as np
import pytest

from engine import circuit
from engine.sim import run_text
from tests.test_circuit_file import FREQS, browser, db
from tests.test_tubes import sound

RATE = 48000

OUTPUT = circuit.check({
    "title": "A 1750H output transformer driven from one plate, into a speaker",
    "parts": {
        "IN": {"kind": "input", "pins": ["drive", "gnd"]},
        "RD": {"kind": "resistor", "value": 3.3e3, "pins": ["drive", "a"]},  # roughly a power tube's plate resistance
        "T1": {"kind": "transformer", "model": "1750H", "pins": ["a", "gnd", "gnd", "b", "spk", "gnd"]},
        "RB": {"kind": "resistor", "value": 100e3, "pins": ["b", "gnd"]},  # the other plate, idle
        "SPK": {"kind": "resistor", "value": 8, "pins": ["spk", "gnd"]},
    },
    "output": "spk",
})

SUPPLY = circuit.check({
    "title": "A full-wave power supply on a 290DX",
    "parts": {
        "WALL": {"kind": "mains", "value": 120, "pins": ["line", "gnd"]},
        "PT": {"kind": "transformer", "model": "290DX", "windings": ["primary", "high1", "high2"],
               "pins": ["line", "gnd", "ra", "ct", "ct", "rb"]},
        "RCT": {"kind": "resistor", "value": 1, "pins": ["ct", "gnd"]},  # the centre tap to ground, through a sense resistor
        "D1": {"kind": "diode", "model": "1N4007", "pins": ["ra", "plus"]},
        "D2": {"kind": "diode", "model": "1N4007", "pins": ["rb", "plus"]},
        "C1": {"kind": "capacitor", "value": 32e-6, "pins": ["plus", "gnd"]},
        "LOAD": {"kind": "resistor", "value": 3.3e3, "pins": ["plus", "gnd"]},  # about 130 mA: a pair of power tubes and a preamp
    },
    "output": "plus",
})


def spice_curve(text, tag):
    f, v = run_text(text, tag, "ac dec 400 30 16k", ["v(spk)"])
    return np.exp(np.interp(np.log(FREQS), np.log(f.real), np.log(abs(v))))


def test_the_output_transformer_curve_matches_ngspice():
    want = spice_curve(circuit.netlist(OUTPUT), "ot_curve")
    got = browser({"doc": circuit.for_browser(OUTPUT), "settings": {}, "freqs": list(FREQS)})["gain"]
    assert np.max(abs(db(got) - db(want))) < .05


def test_the_output_transformer_matches_the_datasheet():
    """Half the primary against the speaker is 14.36 to 1 (28.72 for the whole), so 8 ohms looks like
    8 × 14.36² = 1650 ohms to the plate driving it: mid-band, the speaker gets that divider's share,
    divided by the turns ratio. Inductance rolls off the lows, leakage the highs."""
    got = browser({"doc": circuit.for_browser(OUTPUT), "settings": {}, "freqs": [40, 1000, 15000]})["gain"]
    n = 28.72 / 2
    reflected = 8 * n ** 2
    want = reflected / (3.3e3 + 214 + reflected + 0.41 * n ** 2) / n
    assert got[1] == pytest.approx(want, rel=.02)
    assert got[0] < got[1] and got[2] < got[1]


def test_the_output_transformer_sounds_like_ngspice():
    error, peak = sound(OUTPUT, 40, "ot_sound", probe="spk")
    assert error < .02


def supply(doc, seconds, tag):
    n = int(seconds * RATE)
    t, v = run_text(circuit.netlist(doc), tag, f"tran {1 / RATE:.9g} {seconds:.9g} 0 {1 / RATE:.9g}", ["v(plus)"])
    want = np.interp(np.arange(n) / RATE, t, v)
    got = np.array(browser({"doc": circuit.for_browser(doc), "settings": {}, "input": [0.0] * n, "oversample": False})["out"])
    return got, want


def test_the_power_supply_matches_ngspice():
    """Switched on at t = 0 with the capacitor empty: the charge-up, then the ripple."""
    got, want = supply(SUPPLY, .25, "supply")
    assert np.max(abs(got - want)) < .005 * want.max()


def test_the_power_supply_does_what_a_power_supply_does():
    got, _ = supply(SUPPLY, .25, "supply_check")
    settled = got[int(.15 * RATE):]
    peak = 356.1 * 2 ** .5  # what half the high-voltage winding swings to with no load, from Hammond's drawing
    assert .8 * peak < settled.mean() < .95 * peak  # a little below the peak: winding resistance and the load
    assert 20 < np.ptp(settled) < 40  # about current ÷ (120 Hz × capacitance): 0.12 A ÷ (120 × 32 µF) = 31 V
    ripple = settled.max() - settled.min()  # recharged 120 times a second, sagging in between
    lighter = copy.deepcopy(SUPPLY)
    lighter["parts"]["LOAD"]["value"] = 33e3
    light, _ = supply(lighter, .25, "supply_light")
    assert light[int(.15 * RATE):].mean() > settled.mean() + 10  # less current drawn, less sag
    assert np.ptp(light[int(.15 * RATE):]) < ripple / 3  # and less ripple


DRAWINGS = {  # Hammond's: volts with no load at 120 V in, and ohms at 20 °C. The high-voltage figures are red to red.
    "290DX": {"primary": (120, 1.262), "high": (712.3, 70.27), "bias": (53.01, None), "heater": (6.747, .058), "rectifier": (5.301, .071)},
    "290BX": {"primary": (120, 3.261), "high": (701.89, 112.5), "heater": (6.79, .073), "rectifier": (5.43, .061)},
}


@pytest.mark.parametrize("name", DRAWINGS)
def test_the_power_transformers_match_hammonds_drawings(name):
    w = circuit.models()["transformer"][name]["windings"]
    w = {**w, "high": {k: w["high1"][k] + w["high2"][k] for k in ("turns", "ohms")}}
    for winding, (volts, ohms) in DRAWINGS[name].items():
        assert 120 * w[winding]["turns"] == pytest.approx(volts, rel=1e-3), winding
        if ohms:
            assert w[winding]["ohms"] == pytest.approx(ohms, rel=1e-3), winding
    tap = w["bias"]["turns"] / w["high1"]["turns"]  # the bias is a tap on one half, so it has that share of its copper
    assert w["bias"]["ohms"] == pytest.approx(tap * w["high1"]["ohms"], rel=1e-2)


def test_a_transformer_needs_two_pins_per_winding_and_real_windings():
    bad = copy.deepcopy(SUPPLY)
    bad["parts"]["PT"]["windings"] = ["primary", "high1", "nonsense"]
    with pytest.raises(circuit.CircuitError, match="windings must be from"):
        circuit.check(bad)
    bad = copy.deepcopy(SUPPLY)
    bad["parts"]["PT"]["pins"] = bad["parts"]["PT"]["pins"][:4]
    with pytest.raises(circuit.CircuitError, match="list of 6 pins"):
        circuit.check(bad)


def test_the_parts_list_has_the_transformer_and_rectifiers_but_not_the_wall():
    from engine import catalog
    rows = {r["part"]: r["refs"] for r in catalog.bom(SUPPLY)}
    assert rows["290DX"] == ["PT"] and rows["1N4007"] == ["D1", "D2"]
    assert not any("WALL" in refs for refs in rows.values())


LESSON = circuit.load("power-supply")


def scope_run(doc, settings, seconds, tag, points=("bplus", "pre")):
    """The lesson's circuit over time in ngspice and on the page, at the rate the page's scope uses."""
    from engine.sim import ROOT
    import json
    import subprocess
    rate = 24000
    t, *vs = run_text(circuit.netlist(doc, settings), tag, f"tran {1 / rate:.9g} {seconds:.9g} 0 {1 / rate:.9g}", [f"v({p})" for p in points])
    n = int(seconds * rate)
    want = {p: np.interp(np.arange(n) / rate, t, v) for p, v in zip(points, vs)}
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "const r=K.trace(j.doc,j.settings,{seconds:j.seconds});process.stdout.write(JSON.stringify(Object.fromEntries(j.points.map(p=>[p,Array.from(r.waves[p])]))))})")
    got = json.loads(subprocess.run(["node", "-e", script], input=json.dumps({"doc": circuit.for_browser(doc), "settings": settings, "seconds": seconds, "points": points}),
                                    text=True, capture_output=True, check=True, cwd=ROOT).stdout)
    return {p: np.array(got[p][:n]) for p in points}, want


def test_the_lessons_supply_matches_ngspice():
    got, want = scope_run(LESSON, {}, .6, "lesson_supply")
    for p in got:
        assert np.max(abs(got[p] - want[p])) < .005 * want[p].max(), p


def test_switching_the_wall_off_matches_ngspice():
    settings = {"WALL.off": .3, "POWER": 1e9, "PREAMP": 1e9}
    got, want = scope_run(LESSON, settings, 1.5, "lesson_off")
    for p in got:
        assert np.max(abs(got[p] - want[p])) < .005 * want[p].max(), p
    assert got["bplus"][-1] > 300  # still lethal a second after switching off


AMP = circuit.load("power-amp")


def test_the_power_amp_rests_where_ngspice_says():
    from tests.test_tubes import operating, spice_op
    points = ["a1", "a2", "s1", "pa", "pb", "kk", "xa"]
    want, got = spice_op(AMP, points, "pa_op"), operating(circuit.for_browser(AMP))
    for p in points:
        assert got[p] == pytest.approx(want[p], rel=1e-4, abs=2e-3), p  # within 0.01%: the size of the leaks ngspice adds (engine/sim.py)
    idle = (415 - got["a1"]) / 214  # the transformer shunt: volts across half the primary, over its 214 ohms
    assert 18e-3 < idle < 22e-3 and 0.6 < idle * got["a1"] / 12 < 0.8  # about 70% of a 6V6GT's 12 watts


@pytest.mark.parametrize("level", (1, 5))  # moderate, and flat out into clipping
def test_the_power_amp_sounds_like_ngspice(level):
    error, peak = sound(AMP, level, f"pa_sound_{level}", probe="spk")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02
