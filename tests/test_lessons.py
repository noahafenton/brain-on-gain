"""Every lesson must be true. These fill in each lesson's formulas the way the page does, and check
that each question's textbook answer agrees with what the simulated circuit actually does."""
import json
import subprocess

import pytest

from engine import circuit, lesson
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
