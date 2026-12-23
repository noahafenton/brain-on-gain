"""Meter practice ("Your multimeter": circuits/*/meter.yaml, the editor's practice mode).

What each task says the meter reads must be what it reads, and in a browser each task must tick
off when, and only when, the leads are on the right points on the right setting."""
import copy
import json
import subprocess

import pytest

from engine import circuit, practice
from engine.circuit import CircuitError
from engine.sim import ROOT
from tests.test_editor import draft, editor, sheet  # noqa: F401  (fixtures and helpers)
from tests.test_repair import pins
from tests.test_site import browser, site  # noqa: F401  (fixtures)

DRILLS = practice.names()
TASKS = [(name, i) for name in DRILLS for i in range(len(practice.load(name)[0]["tasks"]))]
READ = ("const M=require('./site/meter.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{"
        "const [doc,mode,a,b]=JSON.parse(t),x=mode==='volts'?M.volts(doc,{},a):M[mode](doc,{},a,b);"
        "process.stdout.write(JSON.stringify(x===Infinity?'OL':x))})")


@pytest.mark.parametrize("name,i", TASKS)
def test_each_task_reads_what_it_says(name, i):
    t = practice.load(name)[0]["tasks"][i]
    doc = circuit.for_browser(circuit.load(name))
    where = pins(doc)
    leads = [where[t["at"]], None] if t["mode"] == "volts" else [where[p] for p in t["across"]]
    got = json.loads(subprocess.run(["node", "-e", READ], input=json.dumps([doc, t["mode"], *leads]), text=True,
                                    capture_output=True, check=True, cwd=ROOT).stdout)
    want = practice.reads(t)
    if want is None:
        assert got == "OL"
    elif isinstance(want, bool):
        assert got is want
    else:
        assert got == pytest.approx(want, rel=0.01, abs=0.005)


def broken(change):
    lesson, doc = practice.load("clean-boost")
    lesson = copy.deepcopy(lesson)
    change(lesson)
    with pytest.raises(CircuitError) as e:
        practice.check(lesson, doc)
    return str(e.value)


def test_broken_practice_is_refused():
    assert "mode must be one of" in broken(lambda d: d["tasks"][0].update(mode="amps"))
    assert "needs at: a pin" in broken(lambda d: d["tasks"][0].update(at="Q9.base"))
    assert "needs across: two pins" in broken(lambda d: d["tasks"][3].update(across=["RE.0"]))
    assert "reads true (a beep) or false" in broken(lambda d: d["tasks"][7].update(reads=0))
    assert "needs explain" in broken(lambda d: d["tasks"][1].pop("explain"))


def pin_points(page, name):
    """Where each pin is drawn on the sheet: 'Q1.base' -> [x, y]."""
    return page.evaluate("""async (name) => {
        const l = await (await fetch(`lessons/${name}.json`)).json(), out = {};
        for (const [pid, p] of Object.entries(l.circuit.parts)) {
            const g = l.drawing.parts[pid];
            if (g) for (const [pin, at] of Object.entries(Schematic.pinPoints(p, g))) if (at) out[`${pid}.${pin}`] = at;
        }
        return out;
    }""", name)


def test_every_task_ticks_off_when_the_leads_are_in_place(editor, site):
    data = practice.for_browser("clean-boost")
    editor.goto(site + "editor.html?practice=clean-boost", wait_until="domcontentloaded")
    editor.wait_for_selector("#repair .ticket")
    assert "Module 2 · Lesson 1: Your multimeter" in editor.inner_text("#where")
    assert not editor.is_visible("[data-replace]")
    where = pin_points(editor, "clean-boost")
    for i, t in enumerate(data["tasks"]):
        assert t["ask"] in editor.inner_text("#repair .ticket")
        editor.click(f"[data-mode={t['mode']}]")
        editor.evaluate("window.scrollTo(0, 0)")
        at = sheet(editor)
        if t["mode"] == "volts":
            editor.mouse.click(*at(*where[t["at"]]))
        else:
            if t["mode"] == "diode":  # the wrong way round first: not done yet
                editor.mouse.click(*at(*where[t["across"][1]]))
                editor.mouse.click(*at(*where[t["across"][0]]))
                assert not editor.locator("#repair .verdict").count(), f"task {i + 1} ticked with the leads backwards"
            editor.mouse.click(*at(*where[t["across"][0]]))
            editor.mouse.click(*at(*where[t["across"][1]]))
        verdict = editor.inner_text("#repair .verdict")
        assert verdict.startswith("✓ You read "), f"task {i + 1}"
        if i + 1 < len(data["tasks"]):
            editor.click("[data-nexttask]")
    assert "All 8 measured" in editor.inner_text("#repair")
    kept = editor.evaluate("JSON.parse(localStorage.getItem('brainongain.progress')).lessons['practice:clean-boost']")
    assert kept["done"] and len(kept["answered"]) == 8
    editor.goto(site + "course.html", wait_until="domcontentloaded")
    editor.wait_for_selector(".stop .tick")
    assert "All 8 measured" in editor.locator(".stop", has_text="Your multimeter").inner_text()


def test_a_meter_task_shows_its_sections_once_its_done(editor, site):
    data = practice.for_browser("clean-boost")
    editor.goto(site + "editor.html?practice=clean-boost", wait_until="domcontentloaded")
    editor.wait_for_selector("#repair .ticket")
    where = pin_points(editor, "clean-boost")
    for t in data["tasks"][:2]:
        assert not editor.locator("details.deeper").count()
        editor.click(f"[data-mode={t['mode']}]")
        editor.evaluate("window.scrollTo(0, 0)")
        editor.mouse.click(*sheet(editor)(*where[t["at"]]))
        editor.wait_for_selector("#repair .verdict")
        box = editor.locator("#repair details.deeper")
        assert box.count() == len(t["deeper"])
        assert not box.first.locator(".deep-body").is_visible()  # folded to begin with
        box.first.locator("summary").click()
        text = box.first.inner_text()
        assert "From: " in text and "{" not in text and "undefined" not in text
        editor.click("[data-nexttask]")
