"""The repair bench (circuits/*/repair.yaml, site/faults.js, the editor's repair mode).

Every fault must be one you can find by measuring: it changes a reading or the signal, the
solver can run it, and the readings its explanation claims are the ones the learner gets. In a
browser, the bench must play through: measure, replace the wrong part, replace the right one,
and move on, without touching the learner's own design."""
import copy
import json
import subprocess

import pytest

from engine import circuit, repair
from engine.circuit import CircuitError
from engine.sim import ROOT
from tests.test_editor import draft, editor, hear, readings, sheet  # noqa: F401  (fixtures and helpers)
from tests.test_site import browser, site  # noqa: F401  (fixtures)

BENCHES = repair.names()
FAULTS = [(name, i) for name in BENCHES for i in range(len(repair.load(name)[0]["faults"]))]
MEASURE = ("const C=require('./site/circuit.js'),F=require('./site/faults.js'),M=require('./site/meter.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{"
           "const j=JSON.parse(t),one=(doc)=>{const op=C.operating(doc,{}),v=(n)=>n==='gnd'?0:op[n],"
           "g=(n)=>n==='gnd'?0:C.response(doc,{},[1000],n)[0],m=([mode,a,b])=>{const x=M[mode](doc,{},a,b);return x===Infinity?'OL':x};"
           "return{volts:Object.fromEntries(j.points.map(([k,n])=>[k,v(n)])),"
           "signal:Object.fromEntries(j.points.map(([k,n])=>[k,g(n)])),meter:j.meter.map(m),out:C.response(doc,{},[1000])[0]}};"
           "process.stdout.write(JSON.stringify({good:one(j.doc),bad:one({...j.doc,parts:F.apply(j.doc.parts,j.fault)})}))})")


def pins(doc):
    """Every pin of every part, as 'Q1.base' -> the circuit's point name."""
    out = {}
    for pid, p in doc["parts"].items():
        for pin, node in (p["pins"].items() if isinstance(p["pins"], dict) else enumerate(p["pins"])):
            out[f"{pid}.{pin}"] = node
    return out


def checks(doc):
    """What a tech would check with the power off: across every two-legged part (and a knob's track)
    with the resistance setting, and each way across it with the diode setting."""
    out = []
    for pid, p in doc["parts"].items():
        if isinstance(p["pins"], list) and p["kind"] not in ("battery", "source", "input") and p["pins"][0] != p["pins"][-1]:
            a, b = p["pins"][0], p["pins"][-1]
            out += [["ohms", a, b], ["diode", a, b], ["diode", b, a]]
    return out


def measure(name, fault, meter=()):
    """Readings with and without the fault: volts and signal at every pin, the power-off checks,
    and any meter readings asked for as [mode, pin, pin]."""
    doc = circuit.for_browser(circuit.load(name))
    where = pins(doc)
    points = list(where.items())
    asked = [[mode, where[a], where[b]] for mode, a, b in meter]
    data = {"doc": doc, "fault": {k: v for k, v in fault.items() if k in ("part", "fault", "value")}, "points": points,
            "meter": asked + checks(doc)}
    if "value" in fault:
        data["fault"]["value"] = float(circuit.number(fault["value"]))
    done = subprocess.run(["node", "-e", MEASURE], input=json.dumps(data), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


@pytest.mark.parametrize("name,i", FAULTS)
def test_every_fault_can_be_found_by_measuring(name, i):
    bench, _ = repair.load(name)
    got = measure(name, bench["faults"][i])
    good, bad = got["good"], got["bad"]
    assert all(v == v and abs(v) < 1e3 for v in bad["volts"].values()), "the solver can't run this fault"
    moved = max(abs(bad["volts"][k] - good["volts"][k]) for k in good["volts"])
    lost = max(abs(bad["signal"][k] - good["signal"][k]) / max(good["signal"][k], 1e-3) for k in good["signal"])
    def differs(x, y):
        if "OL" in (x, y):
            return x != y
        return abs(x - y) > 0.1 if max(x, y) < 3 else max(x, y) / max(min(x, y), 1e-9) > 1.3
    metered = any(differs(x, y) for x, y in zip(good["meter"], bad["meter"]))
    assert moved > 0.2 or lost > 0.5 or metered, "nothing a meter or a listener could notice changes"


@pytest.mark.parametrize("name,i", FAULTS)
def test_what_each_fault_says_it_reads_is_what_it_reads(name, i):
    f = repair.load(name)[0]["faults"][i]
    asked = [[mode, *m[mode]] for m in f.get("meter") or [] for mode in ("ohms", "diode", "continuity") if mode in m]
    bad = measure(name, f, asked)["bad"]
    for m, got in zip(f.get("meter") or [], bad["meter"]):
        want = m["reads"]
        if want == "OL":
            assert got == "OL", m
        else:
            assert got == pytest.approx(float(circuit.number(want)), rel=0.02, abs=0.005), m
    for ref, volts in (f.get("shows") or {}).items():
        assert bad["volts"][ref] == pytest.approx(volts, abs=0.05), ref
    for ref, times in (f.get("signal") or {}).items():
        assert bad["signal"][ref] == pytest.approx(times, rel=0.02, abs=0.02), ref


@pytest.mark.parametrize("name", BENCHES)
def test_every_fault_says_what_it_reads(name):
    """Each fault's explanation leans on readings, so each must state some for the test above."""
    for f in repair.load(name)[0]["faults"]:
        assert f.get("shows") or f.get("signal") or f.get("meter"), f["part"]


def broken(change):
    bench, doc = repair.load("clean-boost")
    bench = copy.deepcopy(bench)
    change(bench)
    with pytest.raises(CircuitError) as e:
        repair.check(bench, doc)
    return str(e.value)


def test_a_broken_bench_is_refused():
    assert "no such part" in broken(lambda b: b["faults"][0].update(part="R99"))
    assert "can't be 'low'" in broken(lambda b: b["faults"][1].update(fault="low", value=5))
    assert "isn't in the pedal" in broken(lambda b: b["faults"][1].update(part="AMP"))
    assert "needs a hint" in broken(lambda b: b["faults"][1].pop("hint"))
    assert "says what value is there instead" in broken(lambda b: b["faults"][2].pop("value"))
    assert "no such pin" in broken(lambda b: b["faults"][1]["shows"].update({"Q1.gate": 1}))
    assert "needs a pin" in broken(lambda b: b["reference"].append({"pin": "Q9.base", "name": "x"}))
    assert "needs ohms, diode or continuity" in broken(lambda b: b["faults"][1].update(meter=[{"ohms": ["R1.0"], "reads": 1}]))


# ---------- in a browser ----------

def fix(page, pid):
    page.click("[data-tool=select]")
    page.click(f"#sheet [data-id={pid}] > :first-child", force=True)  # the part itself (its tap area is transparent), not its label
    page.click(f"[data-replace={pid}]")


def test_the_bench_plays_through_and_leaves_your_design_alone(editor, site):
    mine = draft(editor)  # the learner's own design, from the blank editor
    editor.goto(site + "editor.html?repair=clean-boost", wait_until="domcontentloaded")
    editor.wait_for_selector("#repair .ticket")
    assert "Module 2 · Lesson 2: Fix the clean boost" in editor.inner_text("#where")
    assert not editor.is_visible("[data-tool=resistor]") and not editor.is_visible("#save")  # nothing to edit on the bench
    assert "Battery +\t9.00 V" in editor.inner_text("#repair table")  # what a working one reads

    # Boost 1: a tired battery. The probe on the base reads low.
    q = editor.evaluate("(() => { const c = document.querySelector('#sheet [data-id=Q1] circle'); return [+c.getAttribute('cx') - 4, +c.getAttribute('cy')]; })()")
    at = sheet(editor)
    editor.mouse.click(*at(q[0] - 30, q[1]))
    assert readings(editor)[0][1] == "0.45 V"
    fix(editor, "RC")
    assert "That part was fine" in editor.inner_text("#repair .verdict")
    fix(editor, "R2")
    assert "Hint:" in editor.inner_text("#repair")  # two wrong guesses bring the hint
    fix(editor, "BAT")
    assert editor.inner_text("#repair .verdict").startswith("Fixed. It took 3 replacements.")
    assert readings(editor)[0][1] == "0.78 V"  # working again
    editor.click("[data-next]")

    # The rest, first time each.
    for pid in ["R1", "RE", "Q1", "CIN", "COUT"]:
        fix(editor, pid)
        assert "First time, no parts wasted." in editor.inner_text("#repair .verdict"), pid
        if pid != "COUT":
            editor.click("[data-next]")
    assert "All 6 fixed" in editor.inner_text("#repair")
    assert draft(editor) == mine
    kept = editor.evaluate("JSON.parse(localStorage.getItem('brainongain.progress'))")["lessons"]["repair:clean-boost"]
    assert kept["done"] and sorted(kept["answered"]) == ["0", "1", "2", "3", "4", "5"]


def test_hear_the_broken_one_a_working_one_and_trace_the_signal(editor, site):
    editor.goto(site + "editor.html?repair=clean-boost", wait_until="domcontentloaded")
    editor.wait_for_selector("#repair .ticket")
    editor.click("[data-good]")
    assert editor.get_attribute("[data-good]", "aria-pressed") == "true"
    hear(editor, "a working clean boost, on the repair bench")
    q = editor.evaluate("(() => { const c = document.querySelector('#sheet [data-id=Q1] circle'); return [+c.getAttribute('cx') - 4, +c.getAttribute('cy')]; })()")
    at = sheet(editor)  # the bench starts with the probe in hand
    editor.mouse.click(*at(q[0] + 20, q[1] - 50))
    editor.click("[data-listen='0']")
    hear(editor, "a working one, listening at the collector")


def test_the_course_map_leads_to_the_bench(editor, site):
    editor.goto(site + "course.html", wait_until="domcontentloaded")
    editor.wait_for_selector(".module")
    stop = editor.locator(".stop", has_text="Fix the clean boost")
    assert "repair bench" in stop.inner_text().lower()
    stop.locator("a.go").click()
    editor.wait_for_url("**/editor.html?repair=clean-boost")
    editor.wait_for_selector("#repair .ticket")


def test_the_bench_remembers_what_you_fixed(editor, site):
    editor.goto(site + "editor.html?repair=clean-boost", wait_until="domcontentloaded")
    editor.wait_for_selector("#repair .ticket")
    fix(editor, "BAT")
    editor.reload()
    editor.wait_for_selector("#repair .ticket")
    assert "Picking up at boost 2" in editor.inner_text("#status")
    assert "boost 2 of 6 · 1 fixed" in editor.inner_text("#repair h2").lower()  # shown in capitals
    assert "It makes no sound at all" in editor.inner_text("#repair .ticket")
    editor.goto(site + "course.html", wait_until="domcontentloaded")
    stop = editor.locator(".stop", has_text="Fix the clean boost")
    editor.wait_for_selector(".stop .tick")
    assert "1 of 6 fixed" in stop.inner_text() and stop.locator("a.go").inner_text() == "Carry on"


@pytest.mark.parametrize("name", BENCHES)
def test_every_bench_can_be_finished(editor, site, name):
    """Fix each fault first time, using the other half of the chip where that's allowed too."""
    bench = repair.for_browser(name)
    editor.goto(site + f"editor.html?repair={name}", wait_until="domcontentloaded")
    editor.wait_for_selector("#repair .ticket")
    noun = bench["noun"][0].upper() + bench["noun"][1:]
    for i, f in enumerate(bench["faults"]):
        assert f"{noun} {i + 1} of {len(bench['faults'])}".lower() in editor.inner_text("#repair h2").lower()
        assert f["complaint"] in editor.inner_text("#repair .ticket")
        fix(editor, (f.get("accept") or [f["part"]])[0])
        assert "First time, no parts wasted." in editor.inner_text("#repair .verdict"), f["part"]
        if i + 1 < len(bench["faults"]):
            editor.click("[data-next]")
    assert f"All {len(bench['faults'])} fixed" in editor.inner_text("#repair")
    assert editor.evaluate(f"JSON.parse(localStorage.getItem('brainongain.progress')).lessons['repair:{name}'].done")


def test_a_fault_keeps_its_sections_back_until_its_fixed(editor, site):
    bench = repair.for_browser("clean-boost")
    editor.goto(site + "editor.html?repair=clean-boost", wait_until="domcontentloaded")
    editor.wait_for_selector("#repair .ticket")
    fix(editor, "RC")  # a wrong guess, and then the hint, give nothing away
    fix(editor, "R2")
    assert "Hint:" in editor.inner_text("#repair") and not editor.locator("details.deeper").count()
    for i, f in enumerate(bench["faults"]):
        assert not editor.locator("details.deeper").count(), f["part"]
        fix(editor, f["part"])
        assert editor.locator("#repair details.deeper").count() == len(f.get("deeper") or []), f["part"]
        if i + 1 < len(bench["faults"]):
            editor.click("[data-next]")

    # COUT, the last: its figures follow the Boost knob, and it stays open while the knob turns
    box = editor.locator("#repair details.deeper")
    box.locator("summary").click()
    full = box.inner_text()
    assert "4.81 V where yours is set" in full
    editor.evaluate("""() => { const k = document.querySelector('[data-knob=BOOST]'); k.value = 0; k.dispatchEvent(new Event('input', { bubbles: true })); }""")
    assert box.evaluate("(d) => d.open") and "0.049 mV where yours is set" in box.inner_text() and box.inner_text() != full
