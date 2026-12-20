"""Rectifier tubes (kind: rectifier): two vacuum diodes sharing a cathode, I = k V^ex. Held against the datasheet curves
they're fitted to, against ngspice running the same law, and against what a tube rectifier is known for: a voltage drop
that grows with the current, so the supply sags when the amp is pushed, and far more with a 5Y3GT than a 5AR4."""
import numpy as np
import pytest

from engine import circuit
from engine.circuit import models
from tests.test_transformers import scope_run

CURVES = {  # (volts, amps) for each plate, from the datasheets the models are fitted to
    "5AR4": [(5, .050), (10, .125), (15, .220), (20, .350), (30, .650)],
    "5Y3GT": [(17, .025), (27, .050), (36, .075), (43, .100), (50, .125), (57, .150), (68, .200), (80, .250), (99, .350), (108, .400)],
}
WITHIN = {"5AR4": .055, "5Y3GT": .02}


@pytest.mark.parametrize("name", CURVES)
def test_a_rectifier_matches_its_datasheet_curve(name):
    m = models()["rectifier"][name]
    for volts, amps in CURVES[name]:
        assert m["k"] * volts ** m["ex"] == pytest.approx(amps, rel=WITHIN[name]), (volts, amps)


SUPPLY = circuit.check({
    "title": "A Deluxe Reverb style supply: the 290DX, a 5AR4, and a reservoir capacitor feeding a load",
    "parts": {
        "WALL": {"kind": "mains", "value": 120, "pins": ["line", "gnd"]},
        "PT": {"kind": "transformer", "model": "290DX", "windings": ["primary", "high1", "high2"],
               "pins": ["line", "gnd", "ra", "gnd", "gnd", "rb"]},
        "RECT": {"kind": "rectifier", "model": "5AR4", "pins": {"plate1": "ra", "plate2": "rb", "cathode": "bplus"}},
        "C1": {"kind": "capacitor", "value": 22e-6, "pins": ["bplus", "gnd"]},
        "LOAD": {"kind": "resistor", "value": 4.7e3, "pins": ["bplus", "gnd"]},  # about 90 mA: a pair of 6V6s and a preamp
    },
    "output": "bplus",
})


@pytest.mark.parametrize("tube", ("5AR4", "5Y3GT", "EZ81"))
def test_a_tube_rectified_supply_matches_ngspice(tube):
    got, want = scope_run(SUPPLY, {"RECT.model": tube}, .5, f"rect_{tube}", points=("bplus", "ra"))
    assert np.max(abs(got["bplus"] - want["bplus"])) < .005 * want["bplus"].max()  # B+, at every moment
    # A plate snaps down when its half of the tube stops conducting, through the transformer's leakage inductance,
    # within one step: the two simulators land at different points on that edge. Overall it's within 1%.
    assert np.sqrt(np.mean((got["ra"] - want["ra"]) ** 2)) < .01 * np.max(abs(want["ra"]))


def test_the_5y3_drops_about_five_times_the_voltage_of_the_5ar4():
    a, b = (models()["rectifier"][t] for t in ("5AR4", "5Y3GT"))
    drop = lambda m, amps: (amps / m["k"]) ** (1 / m["ex"])
    assert 4 < drop(b, .125) / drop(a, .125) < 6  # 50 V against 10 V, at 125 mA


def test_the_5y3_makes_the_supply_sag_more():
    """The same supply, lightly and heavily loaded: how far B+ falls with each tube in the socket. The transformer's
    windings sag the same either way; the 5Y3GT adds tens of volts more of its own."""
    def bplus(tube, load):
        got, _ = scope_run(SUPPLY, {"RECT.model": tube, "LOAD": load}, .5, f"sag_{tube}_{load}", points=("bplus",))
        return got["bplus"][-400:].mean()  # the last 1/60 s
    sag = {tube: bplus(tube, 47e3) - bplus(tube, 4.7e3) for tube in ("5AR4", "5Y3GT")}
    print({t: f"{s:.1f} V" for t, s in sag.items()})
    assert sag["5Y3GT"] > sag["5AR4"] + 20


EZ81_SUPPLIES = [(250, 150, .160, 245), (350, 230, .150, 352), (450, 310, .100, 497)]  # JJ's datasheet, capacitor input


@pytest.mark.parametrize("volts, ohms, amps, dc", EZ81_SUPPLIES)
def test_the_ez81_gives_its_datasheets_supplies(volts, ohms, amps, dc):
    """JJ gives the EZ81 as typical supplies, not a curve: 2 x volts through ohms each, into 50 µF at 50 Hz, drawing
    amps, gives dc. The model is fitted to all three."""
    import json, subprocess
    from engine.sim import ROOT
    script = """const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);
      const doc={title:'EZ81',output:'out',parts:{
        WA:{kind:'mains',value:j.volts,freq:50,pins:['sa','gnd']},WB:{kind:'mains',value:j.volts,freq:50,pins:['gnd','sb']},
        RA:{kind:'resistor',value:j.ohms,pins:['sa','pa']},RB:{kind:'resistor',value:j.ohms,pins:['sb','pb']},
        D:{kind:'rectifier',model:j.model,pins:{plate1:'pa',plate2:'pb',cathode:'out'}},
        C:{kind:'capacitor',value:50e-6,pins:['out','gnd']},L:{kind:'resistor',value:j.dc/j.amps,pins:['out','gnd']}}};
      let out=j.dc;
      for (let pass=0;pass<4;pass++){doc.parts.L.value=out/j.amps;const r=C.run(doc,{},new Float64Array(48000),24000,1,null,['out']);
        const w=r.watched.out.slice(-960);out=w.reduce((a,b)=>a+b,0)/w.length;}
      process.stdout.write(JSON.stringify(out));});"""
    m = {"name": "EZ81", **models()["rectifier"]["EZ81"]}
    job = {"volts": volts, "ohms": ohms, "amps": amps, "dc": dc, "model": {"name": "EZ81", "k": m["k"], "ex": m["ex"]}}
    got = json.loads(subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT).stdout)
    assert got == pytest.approx(dc, rel=.01)


def test_the_ez81_sits_between_the_5ar4_and_the_5y3():
    drop = {t: (.125 / models()["rectifier"][t]["k"]) ** (1 / models()["rectifier"][t]["ex"]) for t in ("5AR4", "EZ81", "5Y3GT")}
    assert drop["5AR4"] < drop["EZ81"] < drop["5Y3GT"], drop
