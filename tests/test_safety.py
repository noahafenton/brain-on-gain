"""The safety lesson (circuits/safety): the Deluxe Reverb's supply, unplugged. Held against ngspice with the tubes warm
and cold, against the whole amp's own supply, and checking that clipping a discharge tool on partway through a scope
(`connect`) carries on from exactly where the circuit was."""
import json
import subprocess

import numpy as np
import pytest

from engine import circuit, lesson
from engine.circuit import CircuitError
from engine.sim import ROOT
from tests.test_transformers import scope_run

SUPPLY = circuit.load("safety")
OUT = {"RBL": 1e9, "RDIS": 1e9}                      # neither fitted, as Fender built it
COLD = {**OUT, "PA": 1e9, "TB": 1e9, "TC": 1e9, "TD": 1e9}  # the tubes drawing nothing
POINTS = ("bplus", "b2", "b3", "b4")


def trace(settings, scope):
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "const r=K.trace(j.doc,j.settings,j.scope);process.stdout.write(JSON.stringify(Object.fromEntries(j.points.map(p=>[p,Array.from(r.waves[p])]))))})")
    job = {"doc": circuit.for_browser(SUPPLY), "settings": settings, "scope": scope, "points": list(POINTS)}
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return {p: np.array(v) for p, v in json.loads(done.stdout).items()}


def test_the_supply_lands_where_fender_marks_it():
    got = trace(OUT, {"seconds": 3})
    for point, fender in (("bplus", 420), ("b2", 415), ("b3", 325), ("b4", 280)):
        assert got[point][-800:].mean() == pytest.approx(fender, rel=.02), point


@pytest.mark.parametrize("tubes", ["warm", "cold"])
def test_unplugging_matches_ngspice(tubes):
    settings = {**(OUT if tubes == "warm" else COLD), "WALL.off": 1}
    got, want = scope_run(SUPPLY, settings, 2.5, f"safety_{tubes}", points=POINTS)
    for p in POINTS:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p
    if tubes == "cold":  # the lesson's point: unplugged, with nothing to drain it, it holds
        assert got["bplus"][-1] > 440


def test_a_bleeder_drains_it_as_ngspice_does():
    got, want = scope_run(SUPPLY, {**COLD, "RBL": 220e3, "WALL.off": 1}, 6, "safety_bleeder", points=POINTS)
    for p in POINTS:
        assert np.max(abs(got[p] - want[p])) < .005 * np.max(abs(want[p])), p
    assert got["bplus"][-1] < .85 * got["bplus"][24000]  # falling, on its way to nothing


def test_clipping_a_part_on_carries_on_from_where_the_circuit_was():
    """Stopping the run and starting again from its state, with nothing changed, is the same as one run."""
    plain = trace({**COLD, "WALL.off": 1}, {"seconds": 3})
    stopped = trace({**COLD, "WALL.off": 1}, {"seconds": 3, "connect": {"at": 2, "parts": ["RDIS"]}})
    for p in POINTS:
        assert np.max(abs(plain[p] - stopped[p])) < 1e-3, p


def test_the_discharge_tool_drains_it_like_a_resistor_across_the_capacitors():
    got = trace({**COLD, "WALL.off": 1, "RDIS": 10e3}, {"seconds": 6, "connect": {"at": 2, "parts": ["RDIS"]}})
    rate, v = 24000, got["bplus"]
    assert v[2 * rate - 1] > 440  # untouched until it goes on
    # Straight away it's 10k across A's 32 µF; B, C and D, behind the choke and dropping resistors, follow
    start = 2 * rate + 1
    early = (v[start] - v[start + 24]) / (24 / rate)
    assert early == pytest.approx(v[start] / (10e3 * 32e-6 + 10e3 * 16e-6), rel=.5)
    assert v[-1] < 10 and got["b4"][-1] < 20


def scoped(step_scope, settings=None):
    data, doc = lesson.load("safety")
    data["steps"][0] = {**data["steps"][0], "scope": step_scope, "set": settings if settings is not None else data["steps"][0]["set"]}
    lesson.check(data, doc)


def test_a_scope_must_switch_the_wall_off_before_it_clips_anything_on():
    with pytest.raises(CircuitError, match="switch WALL off"):
        scoped({"seconds": 4, "show": ["bplus"], "connect": {"at": 2, "parts": ["RDIS"]}})
    with pytest.raises(CircuitError, match="only clip on resistors"):
        scoped({"seconds": 4, "show": ["bplus"], "connect": {"at": 2, "parts": ["CA1"]}}, {"WALL.off": 1})
    scoped({"seconds": 4, "show": ["bplus"], "connect": {"at": 2, "parts": ["RDIS"]}}, {"WALL.off": 1})


def test_a_long_scope_must_sample_less_often():
    with pytest.raises(CircuitError, match="at most 6 seconds"):
        scoped({"seconds": 45, "show": ["bplus"]})
    with pytest.raises(CircuitError, match="from 1000"):
        scoped({"seconds": 4, "rate": 500, "show": ["bplus"]})
    scoped({"seconds": 45, "rate": 2400, "show": ["bplus"]})
