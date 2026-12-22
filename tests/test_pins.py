"""Which leg is which (site/pins.js, and the pin numbers in circuits/catalog.yaml).

Every part with three or more legs must say where each one is on the real part, the numbers must
add up, and they must reach the drawing and the part panel in both the lessons and the editor."""
import json
import subprocess

import pytest

from engine import catalog, circuit
from engine import lesson as lessons
from engine.sim import ROOT
from tests.test_editor import editor, sheet  # noqa: F401  (fixture)
from tests.test_site import browser, page, site  # noqa: F401  (fixtures)

PINS = ("const Pins=require('./site/pins.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
        "process.stdout.write(JSON.stringify(eval(j.code)))})")


def pins(code, **data):
    done = subprocess.run(["node", "-e", PINS], input=json.dumps({**data, "code": code}), text=True, capture_output=True,
                          check=True, cwd=ROOT)
    return json.loads(done.stdout)


def test_every_pinout_adds_up():
    """Every circuit pin is on a numbered pin, no number is used twice or off the package, and every
    pin of the package is accounted for (transistors have only three)."""
    assert catalog.pin_problems() == []


def test_the_datasheet_numbers():
    c = catalog.load()
    assert c["triode"]["12AX7"]["pins"] == {"plate": [6, 1], "grid": [7, 2], "cathode": [8, 3]}  # GE 12AX7 data sheet
    assert c["pentode"]["EL34"]["pins"] == {"plate": 3, "screen": 4, "grid": 5, "cathode": 8}
    assert c["opamp"]["JRC4558D"]["pins"] == {"out": [1, 7], "minus": [2, 6], "plus": [3, 5], "power": 8}
    assert c["opamp"]["LM308N"]["pins"] == {"out": 6, "minus": 2, "plus": 3, "power": 7}
    assert c["transistor"]["2N3904"]["pins"] == {"emitter": 1, "base": 2, "collector": 3}  # onsemi, TO-92
    assert c["triode"]["300B"]["pins"]["cathode"] == [1, 4]  # the filament is the cathode


def test_every_part_with_three_or_more_legs_says_where_they_are():
    """A pinout, or a note saying how to find out (old germanium transistors weren't standard)."""
    c = catalog.load()
    for kind in ("transistor", "opamp", "triode", "pentode", "rectifier"):
        for name, e in c[kind].items():
            assert "package" in e or e.get("pin_note"), f"{kind} {name}"


def test_a_twin_part_uses_the_half_its_drawing_says():
    doc = circuit.for_browser(circuit.load("tube-screamer"))
    drawing = lessons.load("tube-screamer")[0]["drawing"]["parts"]
    got = pins("[Pins.labels(j.u1, j.d1.unit), Pins.labels(j.u2, j.d2.unit)]", u1=doc["parts"]["U1"], u2=doc["parts"]["U2"],
               d1=drawing["U1"], d2=drawing["U2"])
    assert got[0] == {"out": "1", "minus": "2", "plus": "3", "power": "8"}
    assert got[1] == {"out": "7", "minus": "6", "plus": "5", "power": "8"}  # the 4558's second half; power is shared
    tube = circuit.for_browser(circuit.load("triode-stage"))["parts"]["V1"]
    assert pins("Pins.labels(j.v, 1)", v=tube) == {"plate": "6", "grid": "7", "cathode": "8"}


@pytest.mark.parametrize("kind,name", [(k, n) for k in ("opamp", "triode", "pentode", "rectifier", "transistor")
                                       for n, e in catalog.load()[k].items() if "package" in e] + [("pot", "pot")])
def test_the_picture_numbers_every_pin_and_tags_the_parts_own(kind, name):
    part = {"kind": kind, **({"part": name} if kind != "pot" else {"value": 1e5})}
    where = catalog.pinout(part)
    svg = pins("Pins.figure(j.kind, j.where, 1)", kind=kind, where=where)
    count = catalog.PIN_COUNT[where["package"]["shape"]]
    for n in range(1, count + 1):
        assert f">{n}</text>" in svg, f"{name}: pin {n} isn't numbered"
    tags = pins("Object.values(Pins.ROLES[j.kind]).map((r) => r.tag)", kind=kind)
    for tag in tags:
        assert f">{tag.replace('−', '−')}</text>" in svg, f"{name}: {tag} isn't marked"


def test_the_explanation_names_each_pin_and_warns_where_makers_differ():
    text = pins("Pins.explain(j.p, 1)", p={"kind": "transistor", "pinout": catalog.pinout({"kind": "transistor", "part": "2N3904"})})
    assert "Pin 1: Emitter" in text and "Pin 2: Base" in text and "Pin 3: Collector" in text
    assert "Philips" in text  # its collector and emitter swap places
    text = pins("Pins.explain(j.p, 2)", p={"kind": "triode", "pinout": catalog.pinout({"kind": "triode", "part": "12AX7"})})
    assert "Pin 1: Plate" in text and "second half" in text and "other half is on pins 6, 7 and 8" in text
    text = pins("Pins.explain(j.p, 1)", p={"kind": "triode", "pinout": catalog.pinout({"kind": "triode", "part": "6DJ8"})})
    assert "Pin 9</b>: Shield" in text


# ---------- in a browser ----------

def test_a_lesson_shows_the_tubes_pin_numbers_and_explains_them(page, site):
    page.goto(site + "learn.html?lesson=triode-stage", wait_until="domcontentloaded")
    page.wait_for_selector("#steps button")
    v1 = page.locator("#circuit [data-id=V1]")
    assert [t for t in v1.locator("text").all_text_contents() if t.isdigit()] == ["6", "7", "8"]
    v1.click()
    page.click("#tip summary")
    tip = page.inner_text("#tip")
    assert "Pin 6: Plate (anode)" in tip and "Pin 7: Grid" in tip and "Pin 8: Cathode" in tip
    assert "9-pin miniature (noval) socket" in tip
    assert page.locator("#tip svg.package").is_visible()


def test_op_amps_in_the_lessons_show_their_chip_pins(page, site):
    page.goto(site + "learn.html?lesson=tube-screamer", wait_until="domcontentloaded")
    page.wait_for_selector("#steps button")
    for pid, want in (("U1", ["1", "2", "3"]), ("U2", ["5", "6", "7"])):
        got = sorted(t for t in page.locator(f"#circuit [data-id={pid}] text").all_text_contents() if t.isdigit())
        assert got == want, pid


def test_the_editor_places_tubes_and_explains_their_pins(editor):  # noqa: F811
    at = sheet(editor)
    editor.click("[data-tool=triode]"); editor.mouse.move(*at(500, 300)); editor.mouse.click(*at(500, 300))
    text = editor.inner_text("#problems")
    assert "Tubes need a high-voltage supply" in text and "V1 has a leg that isn't connected" in text
    editor.click("#inspector summary")
    assert "Pin 6: Plate (anode)" in editor.inner_text("#inspector")
    editor.select_option("#f-unit", "2")  # the other half of the 12AX7
    assert sorted(t for t in editor.locator("#sheet [data-id=V1] text").all_text_contents() if t.isdigit()) == ["1", "2", "3"]
    editor.click("[data-tool=source]"); editor.mouse.move(*at(200, 300)); editor.mouse.click(*at(200, 300))
    assert "Tubes need a high-voltage supply" not in editor.inner_text("#problems")


def test_the_editor_explains_a_transistors_legs(editor, site):  # noqa: F811
    editor.goto(site + "editor.html?open=clean-boost", wait_until="domcontentloaded")
    editor.wait_for_selector(".bom")
    editor.click("#sheet [data-id=Q1] circle")
    editor.click("#inspector summary")
    text = editor.inner_text("#inspector")
    assert "TO-92 plastic package" in text and "Pin 1: Emitter" in text


def test_the_power_supply_lesson_shows_a_scope_and_no_player(page, site):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(site + "learn.html?lesson=power-supply", wait_until="domcontentloaded")
    page.wait_for_selector("#steps button")
    assert page.locator("#player").is_hidden()
    page.click("#s-reservoir")
    assert "The voltage over time" in page.inner_text("#curvecap") and "B+ (the main supply)" in page.inner_text("#curvecap")
    assert page.locator("#curve path").count() > 10
    page.fill("#c-C1", "1000")  # the biggest capacitor: less ripple
    page.dispatch_event("#c-C1", "input")
    assert "100 µF" in page.inner_text("#panel")
    page.click("#circuit [data-id=PT] rect")
    assert "Power transformer" in page.inner_text("#tip")
    assert errors == []
