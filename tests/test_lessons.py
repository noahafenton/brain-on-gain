"""Every lesson must be true. These fill in each lesson's formulas the way the page does, and check
that each question's textbook answer agrees with what the simulated circuit actually does."""
import json
import math
import subprocess

import pytest

from engine import circuit, deeper, lesson
from engine.sim import CIRCUITS, ROOT

LESSONS = sorted(p.parent.name for p in CIRCUITS.glob("*/lesson.yaml"))


def filled(name):
    done = subprocess.run(["node", str(ROOT / "tests" / "lesson.js")], input=json.dumps(lesson.for_browser(name)),
                          text=True, capture_output=True, check=True)
    return json.loads(done.stdout)


@pytest.mark.parametrize("name", LESSONS)
def test_every_formula_works(name):
    for step in filled(name):
        assert "error" not in step, f"{name}, step {step['id']}: {step.get('error')}"
        for key, text in step["text"].items():
            assert "{" not in text and "NaN" not in text and "Infinity" not in text, f"{name}/{step['id']}/{key}: {text}"


@pytest.mark.parametrize("name", LESSONS)
def test_textbook_answers_agree_with_the_simulator(name):
    for step in filled(name):
        q = step.get("question")
        if q:
            miss = abs(q["answer"] - q["check"]) / abs(q["check"])
            print(f"{name}/{step['id']}: textbook {q['answer']:.4g}, simulated {q['check']:.4g} ({miss:.1%})")
            assert miss < q["agree"], f"{step['id']}: textbook {q['answer']:.4g} vs simulated {q['check']:.4g}"


@pytest.mark.parametrize("name", LESSONS)
def test_dig_deeper_figures_agree_with_the_simulator(name):
    """A "Dig deeper" section states datasheet and textbook figures. Each one it checks must match the circuit."""
    for step in filled(name):
        for c in step.get("checks", []):
            miss = abs(c["claim"] - c["sim"]) / abs(c["sim"])
            print(f"{name}/{step['id']}/{c['title']}: textbook {c['claim']:.4g}, simulated {c['sim']:.4g} ({miss:.1%})")
            assert miss < c["agree"], f"{step['id']}, {c['title']}: textbook {c['claim']:.4g} vs simulated {c['sim']:.4g}"


def test_dig_deeper_needs_its_sources():
    data, doc = lesson.load("tube-screamer")
    data["steps"][0]["deeper"][0]["sources"] = ["nowhere"]
    with pytest.raises(circuit.CircuitError, match="nowhere"):
        lesson.check(data, doc)


def test_every_question_and_check_is_still_there():
    """A question or a check lost in a rewrite would pass every other test here. If you meant to drop one, change these."""
    steps = [step for name in LESSONS for step in lesson.load(name)[0]["steps"]]
    sections = [d for step in steps for d in step.get("deeper") or []]
    assert sum("question" in d for d in sections) >= 58
    assert sum(len(d.get("checks") or []) for d in sections) >= 207


def refused(change, match, name="guitar-knobs"):
    data, doc = lesson.load(name)
    change(data)
    with pytest.raises(circuit.CircuitError, match=match):
        lesson.check(data, doc)


@pytest.mark.parametrize("key", ("depth", "engineer", "predict"))
def test_a_step_from_when_there_were_two_depths_is_refused(key):
    refused(lambda d: d["steps"][0].update({key: "engineer"}), f"step pickup: {key} is gone")
    refused(lambda d: d.update(engineer_only=True), "engineer_only is gone")


def test_a_section_without_sources_has_to_say_so():
    sections = lambda d: d["steps"][0]["deeper"]
    refused(lambda d: sections(d)[0].pop("sources"), "or sources: none")
    refused(lambda d: sections(d)[0].update(sources="rdh"), "list of keys")
    data, doc = lesson.load("guitar-knobs")
    sections(data).append({"title": "Ours", "text": "No source.", "sources": "none"})
    lesson.check(data, doc)


def test_mistakes_in_a_question_are_caught():
    def asks(d):
        return next(s for s in d["steps"][0]["deeper"] if "question" in s)
    refused(lambda d: asks(d)["question"].pop("check"), "needs check")
    refused(lambda d: asks(d)["question"].update(unit="furlongs"), "unit must be one of")
    refused(lambda d: asks(d)["question"].update(set={"NOPE": 1}), "NOPE")
    refused(lambda d: d["steps"][0]["deeper"].append(asks(d)), "only one")


def test_a_choice_label_has_to_be_text():
    """YAML reads a bare On or Off as true or false, and the button said that."""
    refused(lambda d: d["controls"]["BRILL"]["choices"][0].__setitem__(0, False), "BRILL.*text, not False", "ac15")
    data, _ = lesson.load("ac15")
    assert [label for label, _ in data["controls"]["BRILL"]["choices"]] == ["Off", "On"]


PROGRESS = """const store = { 'brainongain.progress': process.argv[1] }; global.self = globalThis;
global.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => (store[k] = v) };
global.dispatchEvent = () => {}; require('./site/progress.js'); global.fetch = () => Promise.reject(0); require('./site/coursenav.js');
const P = self.Progress, theirs = JSON.parse(process.argv[2]), stop = (id) => self.CourseNav.status({ lesson: id }, P.read());
const seen = ['fuzz', 'cable', 'rat', 'power'].map((id) => { const s = stop(id); return [s.done, s.started]; });
const merged = P.merge(P.read(), theirs); P.finished('rat'); self.CourseNav.ready.catch(() => {});
process.stdout.write(JSON.stringify({ seen, merged, after: stop('rat').done, kept: JSON.parse(store['brainongain.progress']) }));"""


def test_a_lesson_finished_at_either_old_depth_is_still_finished():
    old = {"depth": "engineer", "lessons": {"fuzz": {"player": True, "answered": {}}, "cable": {"engineer": True, "answered": {"length": True}},
                                            "rat": {"answered": {"gain": True}}}}
    account = {"depth": "player", "lessons": {"power": {"engineer": True, "answered": {}}, "repair:fuzz": {"done": True, "answered": {"1": True}}}}
    done = subprocess.run(["node", "-e", PROGRESS, json.dumps(old), json.dumps(account)], text=True, capture_output=True, check=True, cwd=ROOT)
    found = json.loads(done.stdout)
    assert found["seen"] == [[True, True], [True, True], [False, True], [False, False]]
    merged = found["merged"]["lessons"]
    assert {k for k, v in merged.items() if v.get("done")} == {"fuzz", "cable", "power", "repair:fuzz"}
    assert merged["fuzz"]["player"] and merged["power"]["engineer"]  # an older copy of the page still understands it
    assert merged["cable"]["answered"] == {"length": True} and merged["rat"]["answered"] == {"gain": True}
    assert found["after"] and found["kept"]["lessons"]["rat"] == {"answered": {"gain": True}, "done": True}


@pytest.mark.parametrize("name", LESSONS)
def test_every_part_is_drawn_and_explained(name):
    data, doc = lesson.load(name)
    for pid, p in doc["parts"].items():
        assert pid in data["drawing"]["parts"]
        assert p.get("name") and p.get("why")


def test_mistakes_in_a_lesson_are_caught():
    data, doc = lesson.load("guitar-knobs")
    data["steps"][0]["parts"] = ["NOPE"]
    with pytest.raises(circuit.CircuitError, match="NOPE"):
        lesson.check(data, doc)


def test_course_plan_reads():
    plan = lesson.course()
    built = [item for item in plan["lessons"] if item.get("lesson")]
    assert built and all(item["title"] and item["href"] for item in built)


def test_the_course_is_in_numbered_modules():
    plan = lesson.course()
    assert [m["title"] for m in plan["modules"]] == ["How pedals work", "On the bench", "Amplifiers", "Classic amps"]
    for m in plan["modules"]:
        assert [item["number"] for item in m["lessons"]] == list(range(1, len(m["lessons"]) + 1))
        assert all(item["module"] == m["number"] for item in m["lessons"])
    assert len(plan["lessons"]) == sum(len(m["lessons"]) for m in plan["modules"])
    assert lesson.for_browser("rat")["module"] == 1 and lesson.for_browser("rat")["number"] == 9


def test_a_lesson_numbered_out_of_place_is_caught(monkeypatch):
    real = lesson.load
    def misnumbered(name):
        data, doc = real(name)
        return ({**data, "number": 4} if name == "fuzz" else data), doc
    monkeypatch.setattr(lesson, "load", misnumbered)
    with pytest.raises(circuit.CircuitError, match="fuzz: its lesson.yaml says lesson 4"):
        lesson.course()


def lesson_vars(doc, settings):
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(K.env(j.doc,j.settings,null).vars))})")
    done = subprocess.run(["node", "-e", script], input=json.dumps({"doc": doc, "settings": settings}),
                          text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


def test_a_swapped_transistor_reads_its_own_gain():
    """Q1.model: silicon-npn swaps the whole transistor, its current gain Q1.bf included, not just Q1.is and the rest."""
    doc = lesson.for_browser("fuzz")["circuit"]
    fitted, silicon = doc["transistors"][doc["parts"]["Q1"]["model"]["name"]], doc["transistors"]["silicon-npn"]
    assert fitted["bf"] != silicon["bf"]
    stock, swapped = lesson_vars(doc, {}), lesson_vars(doc, {"Q1.model": "silicon-npn"})
    assert stock["Q1.bf"] == fitted["bf"] and stock["Q1.is"] == fitted["is"]
    assert swapped["Q1.bf"] == silicon["bf"] and swapped["Q1.is"] == silicon["is"]
    assert swapped["Q2.bf"] == fitted["bf"]


CUTS = """const K = require('./site/lessonkit.js'); let t = '';
process.stdin.on('data', (d) => (t += d)).on('end', () => { const { doc, sets } = JSON.parse(t);
  process.stdout.write(JSON.stringify(sets.map((s) => { const f = K.env(doc, s, null, {}).funcs; return [f.basscut(), f.treblecut()]; }))); });"""


def test_a_filters_corners_are_right_wherever_its_sliders_go():
    """corner() measures from 100 Hz and bass() from 1 kHz, so they misread this lesson's lower corners and its two cuts
    together. The bass cut here is R1 + R2 with C2, the treble cut R1 beside R2 with C1, while they're far apart."""
    doc = lesson.for_browser("filters")["circuit"]
    settings = [{"R1": r1, "C1": c1, "R3": 1, "C3": 1e-12, "C2": 1e-5, "R2": 1e6}
                for r1 in (1e3, 1e4, 1e5) for c1 in (1e-9, 1e-7, 1e-6)]
    settings.append({**settings[0], "R1": 1e4, "C1": 1e-9, "C2": 1e-9})  # the Bass cut and Design steps
    done = subprocess.run(["node", "-e", CUTS], input=json.dumps({"doc": doc, "sets": settings}), text=True,
                          capture_output=True, check=True, cwd=ROOT)
    for s, (bass, treble) in zip(settings, json.loads(done.stdout), strict=True):
        r1, r2 = s["R1"], s["R2"]
        if r1 * s["C1"] < r2 * s["C2"] / 50:
            assert bass == pytest.approx(1 / (2 * math.pi * (r1 + r2) * s["C2"]), rel=.03), s
            assert treble == pytest.approx(1 / (2 * math.pi * (r1 * r2 / (r1 + r2)) * s["C1"]), rel=.03), s


CORNERS = """const K = require('./site/lessonkit.js'); let t = '';
process.stdin.on('data', (d) => (t += d)).on('end', () => { const { doc, sets } = JSON.parse(t);
  process.stdout.write(JSON.stringify(sets.map((s) => { const f = K.env(doc, s, null, {}).funcs; return [f.corner(), f.corner('in'), f.corner('in', 'out')]; }))); });"""


def test_corner_is_right_past_the_end_of_its_sweep():
    """corner() sweeps to 18 kHz. A cut that starts above that is looked for, not guessed at from the sweep's last two points."""
    doc = {"output": "out", "diodes": {}, "transistors": {}, "parts": {
        "IN": {"kind": "input", "pins": ["in", "gnd"]}, "R": {"kind": "resistor", "value": 1e3, "pins": ["in", "out"]},
        "C": {"kind": "capacitor", "value": 1e-8, "pins": ["out", "gnd"]}}}
    want = [5e3, 17e3, 17.9e3, 18.1e3, 32e3, 200e3, 3e6]
    settings = [{"C": 1 / (2 * math.pi * 1e3 * f)} for f in want] + [{"C": 1e-15}]  # the last never falls 3 dB
    done = subprocess.run(["node", "-e", CORNERS], input=json.dumps({"doc": doc, "sets": settings}), text=True,
                          capture_output=True, check=True, cwd=ROOT)
    *found, never = json.loads(done.stdout)
    for f, corners in zip(want, found, strict=True):
        assert corners == pytest.approx([f] * 3, rel=.002)
    assert never == [pytest.approx(1e7)] * 3  # as far as it looks


def test_a_step_with_choices_opens_on_one_of_them():
    """Otherwise no button shows as pressed, and switching away and back changes the circuit."""
    for name in LESSONS:
        found = lesson.for_browser(name)
        values = {}
        for step in found["steps"]:
            values.update(step.get("set") or {})
            for pid in step.get("controls") or []:
                control = found["controls"][pid]
                if "choices" not in control or not any(k in values for _, change in control["choices"] for k in change):
                    continue  # it starts from the circuit's own values
                assert any(all(values.get(k) == v for k, v in change.items()) for _, change in control["choices"]), \
                    f"{name}, {step['id']}: {pid}"


def test_the_answer_box_has_an_example_for_every_unit():
    done = subprocess.run(["node", "-p", "JSON.stringify(require('./site/lessonkit.js').EXAMPLE)"], text=True, capture_output=True, check=True, cwd=ROOT)
    assert set(json.loads(done.stdout)) == deeper.UNITS


def test_the_power_lessons_design_step_opens_as_the_circuit_is_drawn():
    """After the steps that put noise on the power, back to a guitar going in, and to stock."""
    found = lesson.for_browser("power")
    step = next(s for s in found["steps"] if s["id"] == "design")
    for pid, value in step["set"].items():
        p = found["circuit"]["parts"][pid]
        assert value == pytest.approx(1 if p["kind"] == "input" else p.get("position", p.get("value"))), pid


def test_doubling_the_supply_tells_the_truth_at_every_setting():
    """The step says how much room the supply gives. The wave stays inside it, and fills it only when it clips."""
    found = lesson.for_browser("power")
    step = next(s for s in found["steps"] if s["id"] == "eighteen")
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(j.sets.map((s)=>{const e=K.env(j.doc,s,null,j.extra);"
              "return ['top()','dc(\"vcc\") / 2 - 1.3','input_volts * ratio(200)'].map((f)=>K.calc(f,e))})))})")
    sets = [{**step["set"], "BAT": b, "GAIN": g} for b in (7, 9, 18) for g in (0, .3, .5, .7, .85, 1)]
    data = {"doc": found["circuit"], "sets": sets, "extra": {"tone": step["tone"], "input_volts": found["input_volts"]}}
    done = subprocess.run(["node", "-e", script], input=json.dumps(data), text=True, capture_output=True, check=True, cwd=ROOT)
    for s, (top, room, asked) in zip(sets, json.loads(done.stdout), strict=True):
        assert top == pytest.approx(min(asked, room), rel=.05), s
