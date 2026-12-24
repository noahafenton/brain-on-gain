"""Comparing an amp's voltages with a working one's (site/diagnose.js).

Its quick way to the resting voltages must agree with the full simulation (itself held to ngspice), working and
broken. And it must do its job: name a part that's hidden in an amp whose every other part is a little off, and
leave a healthy amp alone."""
import functools
import json
import subprocess

import pytest

from engine import amps
from engine.sim import ROOT

PLAN = amps.load()
ITEMS = {i["id"]: i for i in PLAN["amps"] + PLAN["pedals"]}
WALL = [i["id"] for i in PLAN["amps"]]
# one of each way the quick method treats a fault: inside the supply, after it, a tube, and a winding
BROKEN = {
    "tweed-5": [{"part": "C2", "fault": "leaky", "value": 2.2e6}, {"part": "V2", "fault": "open"}, {"part": "PT", "fault": "open", "winding": "high1"}, {"part": "RD1", "fault": "value", "value": 30e3}],
    "tweed-15": [{"part": "V2A", "fault": "weak", "value": 0.4}, {"part": "OT", "fault": "open", "winding": "plate1"}],
    "tweed-45": [{"part": "RECT", "fault": "open"}, {"part": "BIAS", "fault": "low", "value": -30}],
}


def run(name, job, **more):
    item = amps.for_browser(ITEMS[name])
    data = {"job": job, "doc": item["circuit"], "drawing": item["drawing"], "skip": item.get("skip", []), **more}
    done = subprocess.run(["node", "tests/diagnose.js"], input=json.dumps(data), text=True, capture_output=True, cwd=ROOT)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def close(quick, full, ids, share, where, least=0.06):
    for q, f, node in zip(quick, full, ids):
        assert abs(q - f) <= max(share * abs(f), least), f"{where}, {node}: {q:.3f} V the quick way, {f:.3f} V in full"


@pytest.mark.parametrize("name", list(ITEMS))
def test_the_quick_voltages_match_the_full_simulation(name):
    got = run(name, "check", faults=BROKEN.get(name, []))
    if name == "tremolo-15":  # its tremolo runs in the full simulation, which catches every later stage mid-swing
        close(got["quick"], got["full"], got["ids"], 0.03, name, least=0.15)
    else:
        close(got["quick"], got["full"], got["ids"], 0.01, name)
    for f in got["faults"]:
        close(f["quick"], f["full"], got["ids"], 0.03, f"{name} with {f['fault']}")


@pytest.mark.parametrize("name", list(ITEMS))
def test_it_finds_hidden_faults_and_leaves_healthy_ones_alone(name):
    got = run(name, "hide", seed=11)
    assert got["healthy"]["fault"] <= 5 and got["healthy"]["unclear"] <= 5, got["healthy"]  # of 500
    assert got["seen"] >= 4
    assert got["found"] >= 0.93 * got["seen"], got["missed"]
    assert got["listed"] <= 2.5, "its lists are too long to be any help"


@functools.cache
def small_tweed():
    return run("tweed-5", "judge", cases=[
        {"bplus": 390, "b2": 341, "b3": 299, "a1": 205, "k1": 1.5},   # healthy, a little high
        {"bplus": 351, "g3": 9.5, "k3": 27.5},                        # DC on the power tube's grid
        {"bplus": 385, "a1": 292, "k1": 0},                           # the first tube passes nothing
        {"bplus": 0},                                                 # nothing at all
        {"k3": 28},                                                   # one reading, more than one explanation
        {"bplus": 385, "a1": 20, "a2": 290, "g3": -5},                # no one fault does this
        {},
    ])


def test_it_reads_the_classic_symptoms_the_way_a_tech_would():
    good, leak, dead, none, one, odd, empty = small_tweed()
    assert good["verdict"] == "good" and not good["parts"]
    assert leak["verdict"] == "fault" and leak["parts"][0] == "C2"
    assert dead["verdict"] == "fault" and dead["parts"][0] == "V1A"
    assert none["parts"][0] == "WALL" and "RECT" in none["parts"]
    assert odd["verdict"] == "unclear"
    assert empty["verdict"] == "none"


def test_it_says_where_to_measure_next_when_one_reading_isnt_enough():
    one = small_tweed()[4]
    assert {"C2", "RK3"} <= set(one["parts"])
    assert one["next"] == "g3", "the grid tells a leaky coupling capacitor from a bad cathode resistor"


def test_a_high_wall_voltage_raises_what_to_expect():
    [high] = run("tweed-5", "judge", wall=126, cases=[{}])
    assert 1.04 < high["volts"]["bplus"] / small_tweed()[0]["volts"]["bplus"] < 1.06
