"""Solving a circuit in blocks (`split` in its circuit.yaml, Circuit.blocks and Circuit.play in site/circuit.js).
The lesson page solves a split circuit one block after another and keeps each block's result, so turning a knob only
re-solves the blocks it's in. That's only honest if each block hardly loads the one before it: every split is held
here against the same circuit solved all at once."""
import json
import subprocess

import numpy as np
import pytest
import yaml

from engine import circuit
from engine import lesson as lessons
from tests.test_circuit_file import ROOT, browser
from tests.test_tubes import dry

RATE = 48000
SPLIT = sorted(p.parent.name for p in (ROOT / "circuits").glob("*/circuit.yaml") if yaml.safe_load(p.read_text()).get("split"))


def settings(doc):
    """A circuit's settings for the browser's solver: JSON has no infinity, and leaving out when the wall is switched off
    means never."""
    return {k: v for k, v in circuit.settings(doc).items() if v != float("inf")}


def node(script, job):
    done = subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def settings_to_try(name):
    """The lesson's own settings, each step's and each comparison's, and every control at both ends."""
    lesson = yaml.safe_load((ROOT / "circuits" / name / "lesson.yaml").read_text())
    tries = [{}]
    for step in lesson.get("steps", []):
        tries += [step.get("set", {}), {**step.get("set", {}), **step.get("compare", {}).get("settings", {})}]
    for pid, c in lesson.get("controls", {}).items():
        tries += [dict(choice) for _, choice in c["choices"]] if "choices" in c else [{pid: c["min"]}, {pid: c["max"]}]
    tries = [{k: (v if k.endswith(".model") else circuit.number(v)) for k, v in t.items()} for t in tries]  # "1G" -> 1e9
    return [dict(t) for t in {json.dumps(t, sort_keys=True): t for t in tries}.values()]


def each_setting(names):
    """A test for each circuit at each setting, so they can run side by side."""
    return [pytest.param(name, setting, id=f"{name}-{i}") for name in names for i, setting in enumerate(settings_to_try(name))]


def test_the_power_amp_splits_between_the_phase_inverter_and_the_power_tubes():
    plan = node("""const C = require("./site/circuit.js"); let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () =>
        process.stdout.write(JSON.stringify(C.blocks(JSON.parse(t)))));""", circuit.for_browser(circuit.load("power-amp")))
    first, second = plan
    assert {"V3", "V4", "CA", "CB"} <= set(first["parts"]) and not {"V1", "V2", "OT"} & set(first["parts"])
    assert {"V1", "V2", "OT", "SPK"} <= set(second["parts"]) and not {"V3", "V4"} & set(second["parts"])
    assert first["gives"] == second["needs"] == ["xa", "xb"]
    assert set(first["stubs"]) == {"V1:grid", "V2:grid"}  # the power tubes' grid current still loads the phase inverter
    assert first["level"] == second["level"] == ["BIAS"]  # the bias supply only sets the DC level at the cut


@pytest.mark.parametrize("name, setting", each_setting(SPLIT))
def test_a_split_circuit_sounds_the_same_as_the_whole_circuit(name, setting):
    doc, x = circuit.for_browser(circuit.load(name)), dry("lead")[: int(.4 * RATE)]
    job = {"doc": doc, "settings": {**settings(circuit.load(name)), **setting}, "input": list(map(float, x))}
    whole, split = np.array(browser(job)["out"]), np.array(browser({**job, "blocks": True})["out"])
    skip = int(.05 * RATE)
    error = np.std(split[skip:] - whole[skip:]) / np.std(whole[skip:])
    print(name, setting, f"{error:.3%}")
    assert error < .005, setting


def test_turning_the_bias_reuses_the_phase_inverter():
    script = """const C = require("./site/circuit.js"), S = require("./site/sound.js"); let t = "";
    process.stdin.on("data", (d) => (t += d)).on("end", () => {
      const job = JSON.parse(t), x = Float64Array.from(job.input), cache = new Map(), keys = [];
      for (const s of job.settings) { C.play(job.doc, s, x, S.RATE, S.OVER, S, cache, "lead"); keys.push([...cache.keys()]); }
      process.stdout.write(JSON.stringify(keys));
    });"""
    doc = circuit.for_browser(circuit.load("power-amp"))
    keys = node(script, {"doc": doc, "input": list(map(float, dry("lead")[: int(.05 * RATE)])),
                         "settings": [{"IN": 1, "BIAS": -39}, {"IN": 1, "BIAS": -50}, {"IN": 2, "BIAS": -50}]})
    assert len(keys[0]) == 2  # the phase inverter, then the power tubes
    assert len(keys[1]) == 3 and keys[0][0] in keys[1]  # new bias: the power tubes again, the phase inverter kept
    assert len(keys[2]) == 4  # new drive: both again (the oldest kept results go first, past four)


OVERSAMPLED = sorted(p.parent.name for p in (ROOT / "circuits").glob("*/circuit.yaml") if yaml.safe_load(p.read_text()).get("oversample"))


@pytest.mark.parametrize("name, setting", each_setting(OVERSAMPLED))
def test_stepping_less_often_sounds_the_same_as_stepping_eight_times_per_sample(name, setting):
    """A circuit can ask to be stepped fewer times per sample (oversample: in its circuit.yaml), which is faster. Here it's
    held against stepping eight times, at every setting its lesson uses, with the lesson's own riff."""
    doc, x = circuit.for_browser(circuit.load(name)), dry("lead")[int(.25 * RATE): int(.6 * RATE)]  # where the riff is playing
    lesson = yaml.safe_load((ROOT / "circuits" / name / "lesson.yaml").read_text())
    x = x * lesson.get("input_volts", 1) / abs(x).max()  # as hard as the lesson's riff
    job = {"settings": {**settings(circuit.load(name)), **setting}, "input": list(map(float, x))}
    coarse = np.array(browser({**job, "doc": doc, "blocks": True})["out"])  # as the page plays it (an amp run from the wall, from idle)
    fine = np.array(browser({**job, "doc": {**doc, "oversample": 8}, "blocks": True})["out"])
    skip = int(.05 * RATE)
    # np.std leaves out any steady offset: the step size shifts the speaker's DC by microvolts, which no speaker plays
    error = np.std(coarse[skip:] - fine[skip:]) / np.std(fine[skip:])
    print(name, setting, f"{error:.3%}")
    assert error < .005, setting


LESSONS = sorted(p.parent.name for p in (ROOT / "circuits").glob("*/lesson.yaml")
                 if yaml.safe_load(p.read_text()).get("listen", "dry") != "none")  # the ones you can hear


@pytest.mark.parametrize("name", LESSONS)
def test_a_riff_played_in_slices_sounds_the_same_as_played_whole(name):
    """The lesson page renders a riff in slices on several cores at once, each starting half a second early (see slices
    in site/sound.js). Joined up, they must sound the same as the riff played straight through, seams included."""
    script = """const C = require("./site/circuit.js"), S = require("./site/sound.js"); let t = "";
    process.stdin.on("data", (d) => (t += d)).on("end", () => {
      const j = JSON.parse(t), x = Float32Array.from(j.input), whole = C.play(j.doc, j.settings, x, S.RATE, S.OVER, S).out;
      const parts = S.slices(x.length, 3), joined = new Float32Array(x.length);
      for (const p of parts) { const { x: y, skip, since } = S.sliceOf(x, p); joined.set(C.play(j.doc, j.settings, y, S.RATE, S.OVER, S, null, "", [], since).out.subarray(skip, skip + p.to - p.from), p.from); }
      process.stdout.write(JSON.stringify({ whole: Array.from(whole), joined: Array.from(joined), seams: parts.slice(1).map((p) => p.from) }));
    });"""
    lesson, doc = lessons.load(name)  # some lessons share another lesson's circuit
    x = dry("lead")[: int(2.4 * RATE)]
    x = x * lesson.get("input_volts", 1) / abs(x).max()
    got = node(script, {"doc": circuit.for_browser(doc), "settings": settings(doc), "input": list(map(float, x))})
    whole, joined = np.array(got["whole"]), np.array(got["joined"])
    skip = int(.05 * RATE)
    assert np.std(joined[skip:] - whole[skip:]) < .002 * np.std(whole[skip:])
    for seam in got["seams"]:  # just after each seam, where a slice that hadn't settled would show
        near = slice(seam, seam + int(.05 * RATE))
        assert np.std(joined[near] - whole[near]) < .005 * max(np.std(whole[near]), 1e-3 * np.std(whole))


WALL = [n for n in LESSONS if any(p["kind"] == "mains" for p in lessons.load(n)[1]["parts"].values())]


@pytest.mark.parametrize("name", WALL)
def test_an_idle_state_handed_to_a_worker_changes_nothing(name):
    """The lesson page works out an amp's idle state for the numbers it shows, and hands it to its workers (idleFor and
    useIdle in site/circuit.js). Each must play exactly what it would have, had it worked the state out itself. That also
    needs a run to owe nothing to the runs before it in the kernel's memory."""
    script = """const C = require("./site/circuit.js"), S = require("./site/sound.js"); let t = "";
    process.stdin.on("data", (d) => (t += d)).on("end", () => {
      const j = JSON.parse(t), x = Float32Array.from(j.input), page = JSON.parse(t).doc, worker = JSON.parse(t).doc;
      const none = C.idleFor(page, j.settings);
      C.idle(page, j.settings);
      const known = structuredClone(C.idleFor(page, j.settings));
      C.useIdle(worker, known);
      const play = (doc) => Array.from(C.play(doc, j.settings, x, S.RATE, S.OVER, S, null, "", [], 1).out);
      process.stdout.write(JSON.stringify({ none, own: play(j.doc), handed: play(worker) }));
    });"""
    lesson, doc = lessons.load(name)
    x = dry("lead")[int(.25 * RATE): int(.35 * RATE)]
    set_ = {k: circuit.number(v) for k, v in lesson["steps"][0].get("set", {}).items() if not k.endswith(".model")}
    got = node(script, {"doc": circuit.for_browser(doc), "settings": {**settings(doc), **set_},
                        "input": list(map(float, x * lesson.get("input_volts", 1) / abs(x).max()))})
    assert got["none"] is None  # nothing's worked out just to hand it over
    assert max(map(abs, got["own"])) > 0 and got["own"] == got["handed"]


@pytest.mark.parametrize("name", LESSONS)
def test_a_circuit_with_an_oscillator_of_its_own_is_told_apart(name):
    """A lesson says when its circuit never comes to rest (free_running). In the editor nobody can, so Circuit.restless works
    it out: it has to agree with every lesson."""
    _, doc = lessons.load(name)
    script = """const C = require("./site/circuit.js"); let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => {
      const j = JSON.parse(t); process.stdout.write(JSON.stringify(C.restless(j.doc, j.settings))); });"""
    assert node(script, {"doc": circuit.for_browser(doc), "settings": settings(doc)}) == bool(doc.get("free_running"))


def test_a_split_must_name_points_in_the_circuit():
    doc = circuit.load("power-amp")
    for bad in (["nowhere"], ["gnd"], ["spk"]):
        with pytest.raises(circuit.CircuitError, match="split"):
            circuit.check({**doc, "split": bad})
