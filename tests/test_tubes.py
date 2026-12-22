"""Tubes (Koren's triode and pentode models, site/circuit.js and engine/circuit.py).

The browser's solver must agree with ngspice running the same equations: on every tube's plate
curves (and screen current, for pentodes, and grid current when the grid goes positive), and on
real stages, at rest, across frequency, and played loud enough to clip."""
import json
import subprocess

import numpy as np
import pytest
from scipy.signal import resample_poly

from engine import circuit
from engine.circuit import models
from engine.render import OVER, RATE, dry
from engine.sim import ROOT, WORK, run_text
from tests.test_circuit_file import browser, db

TRIODES = list(models()["triode"])
PENTODES = list(models()["pentode"])
SENSE = 10.0  # ohms: a little resistor in each supply lead, so the current shows as a voltage


def operating(doc):
    done = subprocess.run(["node", "-e", "const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d)"
                           ".on('end',()=>process.stdout.write(JSON.stringify(C.operating(JSON.parse(t),{}))))"],
                          input=json.dumps(doc), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def spice_op(doc, points, tag):
    """ngspice's operating point, read in full precision (its printout keeps only 7 digits)."""
    values = run_text(circuit.netlist(doc), tag, "op", [f"v({p})" for p in points])[1:]  # first is ngspice's scale vector
    return {p: float(v[0]) for p, v in zip(points, values)}


def curves(kind, name):
    """One circuit holding a copy of the tube at each test point: plate (and screen) fed from fixed
    supplies through SENSE ohms, the grid held at a fixed voltage (or, for the positive grid, fed
    through 10k so the grid current shows)."""
    mu = models()[kind][name]["mu"]
    cut = 250 / mu  # roughly where the plate current stops at 250 V
    plates = (60, 150, 250, 350)
    grids = (0, -0.3 * cut, -0.6 * cut, -0.9 * cut)
    parts, points = {"IN": {"kind": "input", "pins": ["inp", "gnd"]}, "RIN": {"kind": "resistor", "value": 1e3, "pins": ["inp", "gnd"]}}, []
    for i, (vp, vg) in enumerate([(p, g) for p in plates for g in grids] + [(250, 1.0)]):
        n = f"t{i}"
        parts[f"VP{i}"] = {"kind": "source", "value": vp, "pins": [f"{n}s", "gnd"]}
        parts[f"RP{i}"] = {"kind": "resistor", "value": SENSE, "pins": [f"{n}s", f"{n}a"]}
        parts[f"VG{i}"] = {"kind": "source", "value": vg, "pins": [f"{n}gs", "gnd"]}
        parts[f"RG{i}"] = {"kind": "resistor", "value": 10e3 if vg > 0 else SENSE, "pins": [f"{n}gs", f"{n}g"]}
        pins = {"plate": f"{n}a", "grid": f"{n}g", "cathode": "gnd"}
        if kind == "pentode":
            parts[f"VS{i}"] = {"kind": "source", "value": 250, "pins": [f"{n}ss", "gnd"]}
            parts[f"RS{i}"] = {"kind": "resistor", "value": SENSE, "pins": [f"{n}ss", f"{n}k2"]}
            pins["screen"] = f"{n}k2"
            points.append(f"{n}k2")
        parts[f"V{i}"] = {"kind": kind, "model": name, "pins": pins}
        points += [f"{n}a", f"{n}g"]
    return {"title": f"{name} plate curves", "parts": parts, "output": "inp"}, points


@pytest.mark.parametrize("kind,name", [("triode", t) for t in TRIODES] + [("pentode", p) for p in PENTODES])
def test_plate_curves_match_ngspice(kind, name):
    doc, points = curves(kind, name)
    want, got = spice_op(doc, points, f"curves_{name}"), operating(circuit.for_browser(doc))
    for p in points:
        supply = next(q for q in doc["parts"].values() if q["kind"] == "source" and q["pins"][0] == p[:-1] + "s"
                      or q["kind"] == "source" and p.endswith("k2") and q["pins"][0] == p[:-2] + "ss"
                      or q["kind"] == "source" and p.endswith("g") and q["pins"][0] == p[:-1] + "gs")["value"]
        ohms = 10e3 if p.endswith("g") and supply > 0 else SENSE
        i_want, i_got = (supply - want[p]) / ohms, (supply - got[p]) / ohms
        assert i_got == pytest.approx(i_want, rel=1e-4, abs=1e-8), f"{name} at {p}: {i_got * 1e3:.4f} mA, ngspice {i_want * 1e3:.4f} mA"


def test_the_curves_are_the_right_shape():
    """A 12AX7 at 250 V conducts about a milliamp with its grid at -2 V, more with it nearer 0, and
    nothing well past cutoff; its grid draws current once it's positive."""
    doc, points = curves("triode", "12AX7")
    got = operating(circuit.for_browser(doc))
    amps = lambda i, vp: (vp - got[f"t{i}a"]) / SENSE
    # point order: plates (60, 150, 250, 350) × grids (0, -0.75, -1.5, -2.25); then 250 V with the grid at +1 V
    at250 = [amps(8 + j, 250) for j in range(4)]
    assert at250 == sorted(at250, reverse=True) and 0.5e-3 < at250[2] < 2e-3 and at250[0] > 2e-3
    assert (1.0 - got["t16g"]) / 10e3 > 20e-6  # grid current, with the grid driven positive


STAGE = circuit.load("triode-stage")


def test_the_12ax7_stage_rests_where_ngspice_says():
    want, got = spice_op(STAGE, ["a", "k"], "triode_op"), operating(circuit.for_browser(STAGE))
    assert got["a"] == pytest.approx(want["a"], abs=1e-3) and got["k"] == pytest.approx(want["k"], abs=1e-5)
    assert 150 < got["a"] < 200 and 1 < got["k"] < 1.5  # a textbook 12AX7 stage


def test_the_12ax7_stage_curve_matches_ngspice():
    f, v = run_text(circuit.netlist(STAGE), "triode_ac", "ac dec 20 20 40k", ["v(out)"])
    got = browser({"doc": circuit.for_browser(STAGE), "settings": {}, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(abs(v)))) < .05
    assert 33 < db(np.interp(1000, f.real, abs(v))) < 38  # about 60 times, mid-band


def sound(doc, level, tag, probe="out"):
    x = dry("lead")[: int(.5 * RATE)] * level
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / f"{tag}_input.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(doc, {}, source), tag, f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}", [f"v({probe})"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    got = np.array(browser({"doc": circuit.for_browser(doc), "settings": {}, "input": list(map(float, x))})["out"])
    skip = int(.05 * RATE)
    return np.std(got[skip:] - want[skip:len(got)]) / np.std(want[skip:]), abs(want).max()


@pytest.mark.parametrize("level", (0.1, 3))  # clean, and driven into grid current and cutoff
def test_the_12ax7_stage_sounds_like_ngspice(level):
    error, peak = sound(STAGE, level, f"triode_sound_{level}")
    print(level, f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


EL34 = {
    "title": "A single-ended EL34 stage",
    "parts": {
        "HT": {"kind": "source", "value": 300, "pins": ["bplus", "gnd"]},
        "SCR": {"kind": "source", "value": 250, "pins": ["s", "gnd"]},
        "IN": {"kind": "input", "pins": ["drive", "gnd"]},
        "CI": {"kind": "capacitor", "value": 100e-9, "pins": ["drive", "g"]},
        "RG": {"kind": "resistor", "value": 470e3, "pins": ["g", "gnd"]},
        "V1": {"kind": "pentode", "model": "EL34", "pins": {"plate": "a", "screen": "s", "grid": "g", "cathode": "k"}},
        "RK": {"kind": "resistor", "value": 270, "pins": ["k", "gnd"]},
        "CK": {"kind": "capacitor", "value": 100e-6, "pins": ["k", "gnd"]},
        "RA": {"kind": "resistor", "value": 2.5e3, "pins": ["bplus", "a"]},
        "CO": {"kind": "capacitor", "value": 1e-6, "pins": ["a", "out"]},
        "RL": {"kind": "resistor", "value": 100e3, "pins": ["out", "gnd"]},
    },
    "output": "out",
}


def test_an_el34_stage_rests_and_sounds_like_ngspice():
    want, got = spice_op(EL34, ["a", "k"], "el34_op"), operating(circuit.for_browser(EL34))
    assert got["a"] == pytest.approx(want["a"], abs=1e-3) and got["k"] == pytest.approx(want["k"], abs=1e-4)
    error, peak = sound(EL34, 20, "el34_sound")
    print(f"peak {peak:.1f} V, error {error:.3%}")
    assert error < .02


def test_a_cold_tube_reads_open_on_the_meter():
    """Power off, the meter sees through a tube's sockets to nothing: only the parts around it."""
    script = ("const M=require('./site/meter.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const d=JSON.parse(t);"
              "process.stdout.write(JSON.stringify([M.ohms(d,{},'a','k'),M.ohms(d,{},'k','gnd'),M.ohms(d,{},'g','gnd')].map(x=>x===Infinity?'OL':x)))})")
    got = json.loads(subprocess.run(["node", "-e", script], input=json.dumps(circuit.for_browser(STAGE)), text=True,
                                    capture_output=True, check=True, cwd=ROOT).stdout)
    assert got[0] == "OL" and got[1] == pytest.approx(1.5e3, rel=1e-3) and got[2] == pytest.approx(1e6, rel=2e-3)


def test_the_6v6_matches_its_datasheet():
    """Fitted, not from Koren's table, so held to the 6V6GT datasheet's typical operation: plate current within 3%,
    screen current within 26% (Koren's screen equation is its weak spot)."""
    points = [(250, 250, -12.5, 45e-3, 4.5e-3), (315, 225, -13, 34e-3, 2.2e-3), (250, 250, -15, 35e-3, 2.5e-3), (285, 285, -19, 35e-3, 2e-3)]
    parts = {"IN": {"kind": "input", "pins": ["inp", "gnd"]}, "RIN": {"kind": "resistor", "value": 1e3, "pins": ["inp", "gnd"]}}
    for i, (vp, vs, vg, _, _) in enumerate(points):
        parts |= {f"VP{i}": {"kind": "source", "value": vp, "pins": [f"p{i}s", "gnd"]},
                  f"RP{i}": {"kind": "resistor", "value": SENSE, "pins": [f"p{i}s", f"p{i}"]},
                  f"VS{i}": {"kind": "source", "value": vs, "pins": [f"s{i}s", "gnd"]},
                  f"RS{i}": {"kind": "resistor", "value": SENSE, "pins": [f"s{i}s", f"s{i}"]},
                  f"VG{i}": {"kind": "source", "value": vg, "pins": [f"g{i}", "gnd"]},
                  f"V{i}": {"kind": "pentode", "model": "6V6GT", "pins": {"plate": f"p{i}", "screen": f"s{i}", "grid": f"g{i}", "cathode": "gnd"}}}
    got = operating(circuit.for_browser({"title": "6V6GT datasheet points", "parts": parts, "output": "inp"}))
    for i, (vp, vs, vg, plate, screen) in enumerate(points):
        assert (vp - got[f"p{i}"]) / SENSE == pytest.approx(plate, rel=.03), f"plate current at {vp} V, {vg} V"
        assert (vs - got[f"s{i}"]) / SENSE == pytest.approx(screen, rel=.26), f"screen current at {vp} V, {vg} V"


def test_the_12ay7_matches_its_datasheet():
    """Fitted, not from Koren's table, so held to Tung-Sol's datasheet's typical operation: 250 V, -4 V grid, 3 mA,
    1750 µmho and 25k plate resistance."""
    def current(vp, vg):
        parts = {"IN": {"kind": "input", "pins": ["inp", "gnd"]}, "RIN": {"kind": "resistor", "value": 1e3, "pins": ["inp", "gnd"]},
                 "VP": {"kind": "source", "value": vp, "pins": ["ps", "gnd"]}, "RP": {"kind": "resistor", "value": SENSE, "pins": ["ps", "p"]},
                 "VG": {"kind": "source", "value": vg, "pins": ["g", "gnd"]},
                 "V1": {"kind": "triode", "model": "12AY7", "pins": {"plate": "p", "grid": "g", "cathode": "gnd"}}}
        got = operating(circuit.for_browser({"title": "12AY7 datasheet point", "parts": parts, "output": "inp"}))
        return (vp - got["p"]) / SENSE
    assert current(250, -4) == pytest.approx(3e-3, rel=.02)
    gm = (current(250, -3.9) - current(250, -4.1)) / .2
    rp = 10 / (current(255, -4) - current(245, -4))
    assert gm == pytest.approx(1.75e-3, rel=.03) and rp == pytest.approx(25e3, rel=.05)


def pentode_point(model, vp, vs, vg):
    parts = {"IN": {"kind": "input", "pins": ["inp", "gnd"]}, "RIN": {"kind": "resistor", "value": 1e3, "pins": ["inp", "gnd"]},
             "VP": {"kind": "source", "value": vp, "pins": ["ps", "gnd"]}, "RP": {"kind": "resistor", "value": SENSE, "pins": ["ps", "p"]},
             "VS": {"kind": "source", "value": vs, "pins": ["ss", "gnd"]}, "RS": {"kind": "resistor", "value": SENSE, "pins": ["ss", "s"]},
             "VG": {"kind": "source", "value": vg, "pins": ["g", "gnd"]},
             "V1": {"kind": "pentode", "model": model, "pins": {"plate": "p", "screen": "s", "grid": "g", "cathode": "gnd"}}}
    got = operating(circuit.for_browser({"title": f"{model} datasheet point", "parts": parts, "output": "inp"}))
    return (vp - got["p"]) / SENSE, (vs - got["s"]) / SENSE


def test_the_el84_matches_its_datasheet():
    """Fitted, not from Koren's table: Philips' 250 V, -7.3 V point, 48 mA, 5.5 mA screen, 11.3 mA/V, 38k."""
    plate, screen = pentode_point("EL84", 250, 250, -7.3)
    assert plate == pytest.approx(48e-3, rel=.02) and screen == pytest.approx(5.5e-3, rel=.05)
    gm = (pentode_point("EL84", 250, 250, -7.2)[0] - pentode_point("EL84", 250, 250, -7.4)[0]) / .2
    ri = 10 / (pentode_point("EL84", 255, 250, -7.3)[0] - pentode_point("EL84", 245, 250, -7.3)[0])
    assert gm == pytest.approx(11.3e-3, rel=.03) and ri == pytest.approx(38e3, rel=.1)


def test_the_ef86_matches_its_datasheet():
    """Fitted, not from Koren's table: Philips' 250 V plate, 140 V screen, -2 V point: 3 mA, 0.6 mA screen, 2 mA/V."""
    plate, screen = pentode_point("EF86", 250, 140, -2)
    assert plate == pytest.approx(3e-3, rel=.02) and screen == pytest.approx(0.6e-3, rel=.05)
    gm = (pentode_point("EF86", 250, 140, -1.95)[0] - pentode_point("EF86", 250, 140, -2.05)[0]) / .1
    assert gm == pytest.approx(2e-3, rel=.03)
