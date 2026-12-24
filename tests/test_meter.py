"""The multimeter (site/meter.js).

Its readings must be what ngspice reads for the same meter on the same powered-off circuit, built
independently here; simple networks must read what arithmetic says; and the display must read like
a meter's."""
import json
import subprocess

import pytest

from engine import circuit
from engine.circuit import GROUND, models
from engine.sim import ROOT, WORK

SETTINGS = json.loads(subprocess.run(["node", "-e", "process.stdout.write(JSON.stringify(require('./site/meter.js').SETTINGS))"],
                                     text=True, capture_output=True, check=True, cwd=ROOT).stdout)
METER = {"ohms": SETTINGS["ohmmeter"], "diode": SETTINGS["diode"]}


def page(calls):
    """Run meter readings in Node: calls are [doc, mode, red, black]."""
    script = ("const M=require('./site/meter.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{"
              "process.stdout.write(JSON.stringify(JSON.parse(t).map(([d,m,a,b])=>{const x=M[m](d,{},a,b);return x===Infinity?'OL':x})))})")
    done = subprocess.run(["node", "-e", script], input=json.dumps(calls), text=True, capture_output=True, check=True, cwd=ROOT)
    return done.stdout and json.loads(done.stdout)


def ngspice(doc, mode, red, black):
    """The same measurement in ngspice: power off (batteries, sources and the guitar out, op amps as
    their input resistance), every point leaking 1 TΩ to ground, and the meter connected."""
    meter, parts, opamps = METER[mode], {}, models()["opamp"]
    for pid, p in doc["parts"].items():
        if p["kind"] in ("battery", "source", "input"):
            continue
        if p["kind"] == "opamp":
            parts[pid + "in"] = {"kind": "resistor", "value": float(opamps[str(p["model"])]["input_ohms"]), "pins": [p["pins"]["plus"], p["pins"]["minus"]]}
            continue
        parts[pid] = p
    nodes = {n for p in doc["parts"].values() for n in (p["pins"].values() if isinstance(p["pins"], dict) else p["pins"])} - {GROUND}
    for i, n in enumerate(sorted(nodes)):
        parts[f"LEAK{i}"] = {"kind": "resistor", "value": SETTINGS["leak"], "pins": [n, GROUND]}
    parts["METER"] = {"kind": "battery", "value": meter["volts"], "pins": ["meterv", black]}
    parts["METERR"] = {"kind": "resistor", "value": meter["ohms"], "pins": ["meterv", red]}
    text = circuit.netlist({**doc, "parts": parts}) + f".control\nop\nprint v({red}) v({black if black != GROUND else red})\n.endc\n.end\n"
    WORK.mkdir(exist_ok=True)
    (WORK / "meter.cir").write_text(text)
    out = subprocess.run(["ngspice", "-b", str(WORK / "meter.cir")], capture_output=True, text=True).stdout
    read = lambda n: float(next(l for l in out.splitlines() if l.strip().startswith(f"v({n})")).split("=")[1])
    v = read(red) - (read(black) if black != GROUND else 0)
    if mode == "diode":
        return "OL" if v > SETTINGS["over"]["diode"] else v
    left = meter["volts"] - v
    r = meter["ohms"] * v / left if left > 0 else float("inf")
    return "OL" if r > SETTINGS["over"]["ohms"] else r


CASES = [  # (circuit, mode, red lead, black lead, what it is)
    ("power-amp", "ohms", "bplus", "a1", "half the output transformer's primary: the resistance of its wire"),
    ("clean-boost", "ohms", "e", GROUND, "RE, in circuit"),
    ("clean-boost", "ohms", "b", GROUND, "R2, with R1 and the transistor beside it"),
    ("clean-boost", "ohms", "vcc", "c", "RC, in circuit"),
    ("clean-boost", "diode", "b", "e", "the transistor's base-emitter junction"),
    ("clean-boost", "diode", "b", "c", "its base-collector junction"),
    ("clean-boost", "diode", "e", "b", "base-emitter, backwards"),
    ("fuzz", "diode", "b1", GROUND, "a germanium junction: leaky, so it reads low"),
    ("fuzz", "ohms", "e2", "b1", "R4, across the feedback loop"),
    ("fuzz", "ohms", "c1", GROUND, "Q1's collector to ground, through germanium junctions"),
    ("tube-screamer", "diode", "o1", "n1", "the clipping diodes, both ways at once"),
    ("tube-screamer", "ohms", "n1", "d", "RF, with the Drive knob and op amp beside it"),
    ("tube-screamer", "ohms", "o1", "d", "the Drive knob, in circuit"),
    ("tube-screamer", "ohms", "n1", "g1", "RG"),
    ("rat", "ohms", "k", "f1", "RF, the RAT filter resistor, in circuit"),
    ("rat", "diode", "kd", GROUND, "the RAT clipping diodes"),
]


@pytest.mark.parametrize("name,mode,red,black,what", CASES, ids=[f"{c[0]}-{c[1]}-{c[4]}" for c in CASES])
def test_the_meter_reads_what_ngspice_reads(name, mode, red, black, what):
    doc = circuit.load(name)
    want = ngspice(doc, mode, red, black)
    got = page([[circuit.for_browser(doc), mode, red, black]])[0]
    if want == "OL":
        assert got == "OL"
    else:
        assert got == pytest.approx(want, rel=0.005, abs=1e-4), what


def two(r1, r2, how):
    """Two resistors from a to ground: in series (through m) or side by side."""
    parts = {"R1": {"kind": "resistor", "value": r1, "pins": ["a", "m" if how == "series" else "gnd"]},
             "R2": {"kind": "resistor", "value": r2, "pins": ["m" if how == "series" else "a", "gnd"]}}
    return {"parts": parts, "output": "a", "diodes": {}, "transistors": {}}


def test_simple_networks_read_what_arithmetic_says():
    got = page([[two(10e3, 22e3, "series"), "ohms", "a", "gnd"], [two(10e3, 10e3, "parallel"), "ohms", "a", "gnd"],
                [two(1, 2, "series"), "ohms", "a", "gnd"], [two(10e6, 10e6, "series"), "ohms", "a", "gnd"],
                [two(22e6, 22e6, "series"), "ohms", "a", "gnd"], [two(10e3, 22e3, "series"), "ohms", "a", "a"]])
    assert got[0] == pytest.approx(32e3, rel=1e-6) and got[1] == pytest.approx(5e3, rel=1e-6)
    assert got[2] == pytest.approx(3, rel=1e-6)
    assert got[3] == pytest.approx(20e6, rel=1e-3)  # within range, despite the leak to ground
    assert got[4] == "OL" and got[5] == 0           # past the meter's range; both leads on one point


def test_continuity_beeps_only_on_a_near_short():
    got = page([[two(10, 20, "series"), "continuity", "a", "gnd"], [two(100, 20, "series"), "continuity", "a", "gnd"]])
    assert got == [True, False]


def test_power_is_off_for_resistance():
    """A 9 V battery across a 1k resistor: with the power off the meter reads the resistor, not the battery."""
    doc = {"parts": {"B": {"kind": "battery", "value": 9, "pins": ["v", "gnd"]}, "R": {"kind": "resistor", "value": 1e3, "pins": ["v", "gnd"]}},
           "output": "v", "diodes": {}, "transistors": {}}
    assert page([[doc, "ohms", "v", "gnd"], [doc, "volts", "v", None]])[0] == pytest.approx(1e3, rel=1e-6)


def test_a_point_not_in_the_circuit_reads_nothing():
    assert page([[two(1, 2, "series"), "ohms", "nowhere", "gnd"]]) == [None]


def test_the_display_reads_like_a_meter():
    script = ("const M=require('./site/meter.js');process.stdout.write(JSON.stringify(["
              "M.show('ohms',390),M.show('ohms',42800),M.show('ohms',4.7e6),M.show('ohms',Infinity),M.show('ohms',12.34),"
              "M.show('diode',0.5751),M.show('diode',Infinity),M.show('volts',4.5),M.show('volts',0.0423),M.show('volts',1e-6),"
              "M.show('continuity',true),M.show('ohms',null)]))")
    got = json.loads(subprocess.run(["node", "-e", script], text=True, capture_output=True, check=True, cwd=ROOT).stdout)
    assert got == ["390 Ω", "42.8 kΩ", "4.70 MΩ", "OL", "12.3 Ω", "0.575 V", "OL", "4.50 V", "42 mV", "0.00 V", "beep", "–"]


def test_a_transistor_shorted_collector_to_emitter_still_has_its_junctions():
    """0 V from collector to emitter both ways, and a working junction from the base to each: the usual blown transistor."""
    doc = circuit.for_browser(circuit.load("clean-boost"))
    script = ("const F=require('./site/faults.js'),M=require('./site/meter.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{"
              "const doc=JSON.parse(t),bad={...doc,parts:F.apply(doc.parts,{part:'Q1',fault:'short'})};"
              "process.stdout.write(JSON.stringify(['ce','ec','be','bc','eb','cb'].map(([r,b])=>{const v=M.diode(bad,{},r,b);return v===Infinity?'OL':v})))})")
    done = subprocess.run(["node", "-e", script], input=json.dumps(doc), text=True, capture_output=True, check=True, cwd=ROOT)
    ce, ec, be, bc, eb, cb = json.loads(done.stdout)
    assert max(ce, ec) < .001 and eb == cb == "OL"
    assert .6 < be < .7 and be == pytest.approx(bc, abs=.001)
