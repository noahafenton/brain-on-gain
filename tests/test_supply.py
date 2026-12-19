"""An amp run from the wall (the whole amp's supply): it starts switched off, so the page plays and measures it from its
idle state, worked out by running it with no signal (Circuit.idle). These check that's long enough to be the amp's real
resting state, that the supply lands where Fender's schematic marks it, and that it sags as the lesson says."""
import json
import subprocess

import pytest

from engine import circuit
from engine.sim import ROOT

AMP = circuit.for_browser(circuit.load("whole-amp"))
POINTS = ["bplus", "b2", "b3", "b4", "a1p", "a2p", "pa", "pb", "kk", "a1", "a2"]


def node(script, job):
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def idle_and_long(settings):
    """What the page uses (operating(), from idle) and what an 8 s run from cold settles to, over the last cycle."""
    script = """const C = require("./site/circuit.js"); let t = "";
    process.stdin.on("data", (d) => (t += d)).on("end", () => {
      const j = JSON.parse(t), op = C.operating(j.doc, j.settings), n = 400;
      const r = C.run(j.doc, j.settings, new Float64Array(8 * 24000), 24000, 1, null, j.points);
      const long = Object.fromEntries(j.points.map((p) => [p, r.watched[p].slice(-n).reduce((s, x) => s + x, 0) / n]));
      process.stdout.write(JSON.stringify({ op, long }));
    });"""
    return node(script, {"doc": AMP, "settings": settings, "points": POINTS})


@pytest.mark.parametrize("settings", [{}, {"BIAS": -50}, {"RECT.model": "5Y3GT"}, {"VOLUME": 1, "BASS": 1}])
def test_the_idle_state_is_the_amp_at_rest(settings):
    got = idle_and_long(settings)
    for p in POINTS:
        assert got["op"][p] == pytest.approx(got["long"][p], rel=2e-3, abs=.05), (settings, p)


def test_the_supply_lands_where_fender_marks_it():
    op = idle_and_long({})["op"]
    for point, fender in (("bplus", 420), ("b2", 415), ("b3", 325), ("b4", 280)):
        assert op[point] == pytest.approx(fender, rel=.02), point


def test_playing_loud_sags_the_supply_and_the_5y3_sags_it_more():
    script = """const C = require("./site/circuit.js"), K = require("./site/lessonkit.js"); let t = "";
    process.stdin.on("data", (d) => (t += d)).on("end", () => {
      const j = JSON.parse(t), out = {};
      for (const rect of ["5AR4", "5Y3GT"]) {
        const r = K.trace(j.doc, { VOLUME: 0.6, "RECT.model": rect }, { seconds: 0.2, tone: 400 }, 0.2), w = r.waves.bplus;
        out[rect] = { idle: w[0], playing: w.slice(-400).reduce((s, x) => s + x, 0) / 400 };
      }
      process.stdout.write(JSON.stringify(out));
    });"""
    got = node(script, {"doc": AMP})
    stiff, soft = got["5AR4"], got["5Y3GT"]
    print(got)
    assert soft["idle"] < stiff["idle"] - 20  # the 5Y3GT idles lower...
    assert stiff["idle"] - stiff["playing"] > 15  # ...both sag when the amp is played hard...
    assert soft["idle"] - soft["playing"] > 1.3 * (stiff["idle"] - stiff["playing"])  # ...and the 5Y3GT further
