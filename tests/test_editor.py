"""The circuit editor (site/editor.html).

The page's parts list and value printing must agree with engine/catalog.py, the parts it simulates
must use the same models the lessons do, and in a real browser you must be able to draw a circuit,
hear it, open every course circuit, keep a design in a file or your account, and download its
parts list."""
import base64
import hashlib
import json
import subprocess
from urllib.parse import parse_qs, urlparse

import pytest
from playwright.sync_api import Error

from engine import catalog
from engine import lesson as lessons
from engine.circuit import CIRCUITS
from engine.sim import ROOT
from tests.test_site import HEARD, LISTEN, browser, site  # noqa: F401  (fixtures)

LESSONS = sorted(p.parent.name for p in CIRCUITS.glob("*/lesson.yaml"))
# A power supply on its own has nothing to play and no curve, so those lessons don't offer to open in the editor.
EDITABLE = [n for n in LESSONS if lessons.load(n)[0].get("listen") != "none"]
WALL = [n for n in EDITABLE if any(p["kind"] == "mains" for p in lessons.load(n)[1]["parts"].values())]  # amps with their real supply
DRAFT = "brainongain.editor"


def node(code, data):
    """Run `code` with `P` (site/parts.js) and `j` (data) in Node, and return what it prints as JSON."""
    script = ("const P=require('./site/parts.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              f"process.stdout.write(JSON.stringify({code}))}})")
    done = subprocess.run(["node", "-e", script], input=json.dumps(data), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


# ---------- the page's catalog rules match the Python ones ----------

@pytest.mark.parametrize("name", LESSONS)
def test_the_pages_parts_list_matches_the_python_one(name):
    _, doc = lessons.load(name)
    parts = lessons.for_browser(name)["circuit"]["parts"]
    assert node("P.bom(j.cat, j.parts)", {"cat": catalog.for_browser(), "parts": parts}) == catalog.bom(doc)


def test_values_print_the_way_the_python_catalog_prints_them():
    cat = catalog.for_browser()
    cases = [("resistor", v) for v in cat["resistor"]["values"]] + [("pot", v) for v in cat["pot"]["values"]] + \
            [("capacitor", v) for t in cat["capacitor"].values() for v in t["values"]] + [("battery", v) for v in cat["battery"]["values"]]
    got = node("j.map(([k, v]) => P.show(k, v))", cases)
    assert got == [catalog.show(k, v) for k, v in cases]


@pytest.mark.parametrize("name", LESSONS)
def test_the_editor_simulates_each_part_number_with_the_model_its_lesson_uses(name):
    _, doc = lessons.load(name)
    page, cat = lessons.for_browser(name)["circuit"]["parts"], catalog.for_browser()
    for pid, part in doc["parts"].items():
        if part["kind"] in catalog.NUMBERED and catalog.is_part(part):
            number = catalog.part_number(part)
            assert cat[part["kind"]][number]["simulation"] == page[pid]["model"], f"{name} {pid}"


def test_the_parts_list_spreadsheet_is_quoted_and_never_runs_a_formula():
    rows = [{"quantity": 2, "part": '=HYPERLINK("http://example.test")', "description": 'Says "hi", twice', "refs": ["R1", "R2"], "note": "-1"}]
    text = node("P.csv(j)", rows)
    lines = text.split("\r\n")
    assert lines[0] == '"Quantity","Part","Description","Where it goes","Note"'
    assert lines[1] == '"2","\'=HYPERLINK(""http://example.test"")","Says ""hi"", twice","R1 R2","\'-1"'
    assert text.endswith("\r\n")


# ---------- in a browser ----------

@pytest.fixture
def editor(browser, site):
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True)
    page = context.new_page()
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.add_init_script(LISTEN)
    page.goto(site + "editor.html", wait_until="domcontentloaded")
    page.wait_for_selector("#problems li")
    yield page
    context.close()
    assert not problems, problems


def sheet(page):
    """Where a point on the drawing is on the screen."""
    box = page.locator("#sheet").bounding_box()
    scale = box["width"] / page.evaluate("document.getElementById('sheet').viewBox.baseVal.width")
    return lambda x, y: (box["x"] + x * scale, box["y"] + y * scale)


def tap(page, x, y, turn=False):
    """Click a point on the drawing, wherever it is on the page now: the sheet grows as you draw, and can be taller than the
    window. `turn` presses R first, to turn the part about to be placed."""
    page.evaluate("""([x, y]) => { const s = document.getElementById("sheet"), b = s.getBoundingClientRect(), k = b.width / s.viewBox.baseVal.width;
        window.scrollTo({ top: window.scrollY + b.top + y * k - innerHeight / 2, behavior: "instant" }); }""", [x, y])
    at = sheet(page)
    page.mouse.move(*at(x + 1, y))
    if turn:
        page.keyboard.press("r")
    page.mouse.move(*at(x, y)); page.mouse.click(*at(x, y))


def pick(page, pid):
    """Select a part by tapping its middle."""
    g = draft(page)["design"]["drawing"]["parts"][pid]
    page.keyboard.press("Escape")
    tap(page, *(g.get("at") or [(a + b) / 2 for a, b in zip(g["from"], g["to"])]))


def hear(page, where):
    page.wait_for_timeout(300)
    try:
        page.wait_for_function(HEARD, arg=0.01, timeout=20000)
    except Error:
        pytest.fail(f"silent: {where}. Message on the page: {page.inner_text('#msg')!r}")


def draft(page):
    return page.evaluate(f"JSON.parse(localStorage.getItem('{DRAFT}'))")


def settled(page):
    """Wait for an amp run from the wall to be switched on and settle, which the page does in the background."""
    page.wait_for_selector("#problems li:not(.wait)", timeout=30000)


def complete(page):
    settled(page)
    return page.inner_text("#problems").startswith("The drawing is complete")


def build_low_pass(page):
    """Starting from the blank design: guitar, a resistor, a capacitor to ground, and Out."""
    at = sheet(page)
    page.click("[data-tool=resistor]"); page.mouse.move(*at(300, 270)); page.mouse.click(*at(300, 270))
    page.click("[data-tool=wire]")
    page.mouse.click(*at(60, 300)); page.mouse.move(*at(270, 270)); page.mouse.click(*at(270, 270))
    page.mouse.click(*at(330, 270)); page.mouse.move(*at(900, 270)); page.mouse.click(*at(900, 270))
    page.keyboard.press("Escape")
    page.click("[data-tool=capacitor]"); page.mouse.move(*at(500, 330)); page.keyboard.press("r")
    page.mouse.move(*at(500, 331)); page.mouse.click(*at(500, 330))
    page.click("[data-tool=wire]"); page.mouse.click(*at(500, 300)); page.mouse.move(*at(500, 270)); page.mouse.click(*at(500, 270))
    page.click("[data-tool=ground]"); page.mouse.move(*at(500, 360)); page.mouse.click(*at(500, 360))


def test_the_editor_stands_on_its_own_and_links_to_the_amps(editor):
    assert editor.inner_text("#where").startswith("Draw your own circuit")
    assert editor.locator('#where a[href="amps.html"]').count() == 1


def test_a_new_design_says_what_it_still_needs(editor):
    text = editor.inner_text("#problems")
    assert "IN has a leg that isn't connected to anything" in text
    assert "Put an Out label where the signal leaves the pedal" in text
    assert editor.locator("[data-problem]").count() == 1  # the loose leg can be shown on the drawing
    assert editor.text_content("#curve").startswith("Fix the problems")


def test_draw_a_circuit_hear_it_and_download_its_parts_list(editor):
    build_low_pass(editor)
    assert complete(editor), editor.inner_text("#problems")
    assert draft(editor)["design"]["drawing"]["dots"] == [[500, 270]]  # the editor dots the T itself
    editor.click("#play")
    hear(editor, "a resistor and capacitor drawn from scratch")
    editor.click("#sheet [data-id=R1]")
    editor.click("[data-step='1']")  # one value up the E24 series
    assert editor.locator("#f-value option:checked").inner_text() == "11kΩ"
    editor.click("#bypass")
    hear(editor, "bypassed")
    with editor.expect_download() as got:
        editor.click("#csv")
    assert got.value.suggested_filename == "My pedal parts list.csv"
    assert open(got.value.path(), encoding="utf-8", newline="").read().split("\r\n")[1:3] == [
        '"1","11kΩ","Metal film resistor, 1%, 1/4 W","R1",""', '"1","100nF","Film capacitor, polyester box, 63 V","C1",""']


def test_dragging_a_part_takes_its_wires_with_it(editor):
    build_low_pass(editor)
    at = sheet(editor)
    editor.mouse.move(*at(300, 270)); editor.mouse.down()
    editor.mouse.move(*at(300, 290), steps=4); editor.mouse.move(*at(300, 310), steps=4); editor.mouse.up()
    assert complete(editor), editor.inner_text("#problems")
    wires = draft(editor)["design"]["drawing"]["wires"]
    assert [330, 310, 330, 270, 900, 270] in wires  # jogs at the moved end; the output line stays put
    editor.keyboard.press("Control+z")
    assert [330, 270, 900, 270] in draft(editor)["design"]["drawing"]["wires"]


def test_a_part_left_hanging_is_pointed_out(editor):
    build_low_pass(editor)
    at = sheet(editor)
    editor.click("[data-tool=diode]"); editor.mouse.move(*at(700, 450)); editor.mouse.click(*at(700, 450))
    text = editor.inner_text("#problems")
    assert "D1 has a leg that isn't connected to anything" in text
    editor.click("#play")
    assert "Fix the problems" in editor.inner_text("#msg")
    editor.keyboard.press("Delete")  # D1 is selected after placing it
    assert complete(editor)


@pytest.mark.parametrize("name", EDITABLE)
def test_every_course_circuit_opens_complete_with_its_parts_list(editor, site, name):
    editor.goto(site + f"editor.html?open={name}", wait_until="domcontentloaded")
    editor.wait_for_function("document.querySelector('#status').textContent.startsWith('Opened from the course')")
    assert complete(editor), f"{name}: {editor.inner_text('#problems')}"
    assert editor.locator("#curve path").count() > 1
    _, doc = lessons.load(name)
    assert editor.locator(".bom tbody tr").count() == len(catalog.bom(doc))


def test_a_course_circuit_plays_and_its_knobs_work(editor, site):
    editor.goto(site + "editor.html?open=tube-screamer", wait_until="domcontentloaded")
    editor.wait_for_selector("#k-DRIVE")
    editor.click("#play")
    hear(editor, "the Tube Screamer in the editor")
    editor.fill("#k-DRIVE", "100")
    editor.dispatch_event("#k-DRIVE", "change")
    assert editor.inner_text("#ko-DRIVE") == "1.0"
    hear(editor, "the Tube Screamer with the drive turned down")


def test_a_design_file_opens_again_as_it_was(editor, site):
    editor.goto(site + "editor.html?open=rat", wait_until="domcontentloaded")
    editor.wait_for_selector(".bom")
    editor.fill("#name", "My RAT")
    editor.dispatch_event("#name", "change")
    before = draft(editor)["design"]
    with editor.expect_download() as got:
        editor.click("#download")
    assert got.value.suggested_filename == "My RAT.json"
    editor.on("dialog", lambda d: d.accept())
    editor.click("#new")
    assert editor.input_value("#name") == "My pedal"
    editor.click("#open")
    with editor.expect_file_chooser() as chooser:
        editor.click("#openfile")
    chooser.value.set_files(got.value.path())
    editor.wait_for_function("document.querySelector('#status').textContent.startsWith('Opened')")
    assert draft(editor)["design"] == before


def test_a_file_that_isnt_a_design_is_refused(editor, tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"parts": {"R1": {"kind": "flux capacitor"}}, "drawing": {}}))
    editor.click("#open")
    with editor.expect_file_chooser() as chooser:
        editor.click("#openfile")
    chooser.value.set_files(str(bad))
    editor.wait_for_function("document.querySelector('#status').textContent.includes(\"isn't a design\")")
    assert "R1 is a kind of part it doesn't know" in editor.inner_text("#status")
    assert editor.input_value("#name") == "My pedal"  # what was open stays open


def test_saving_signs_you_in_then_saves_to_your_account(editor, site):
    """Save while signed out: sign in (Cognito played by the test), come back, and the design is saved
    without pressing Save again. Then it opens again from the account."""
    def jwt(claims):
        part = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
        return f"{part({'alg': 'none'})}.{part(claims)}.x"

    flow, stored = {}, {}

    def authorize(route):
        q = {k: v[0] for k, v in parse_qs(urlparse(route.request.url).query).items()}
        flow.update(q)
        route.fulfill(status=302, headers={"location": f"{q['redirect_uri']}?code=one-time&state={q['state']}"})

    def tokens(route):
        form = {k: v[0] for k, v in parse_qs(route.request.post_data).items()}
        digest = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).decode().rstrip("=")
        assert digest == flow["code_challenge"]
        route.fulfill(json={"access_token": jwt({"sub": "u1"}), "id_token": jwt({"sub": "u1", "email": "noah@example.com"}),
                            "refresh_token": "r1", "expires_in": 3600, "token_type": "Bearer"})

    def designs(route):
        assert route.request.headers["authorization"].startswith("Bearer ")
        if route.request.method == "POST":
            body = json.loads(route.request.post_data)
            stored.update(id="7d0f3a52-1c2b-4c1e-9a55-2f6f3d1e9b10", name=body["name"], doc=body["doc"])
            return route.fulfill(status=201, json={"design": {"id": stored["id"], "name": body["name"]}})
        route.fulfill(json={"designs": [{"id": stored["id"], "name": stored["name"], "created_at": "2026-12-18T15:00:00Z", "updated_at": "2026-12-18T15:00:00Z"}]})

    editor.route("**/config.json", lambda r: r.fulfill(json={"cognitoDomain": "auth.example.test", "clientId": "web"}))
    editor.route("https://auth.example.test/oauth2/authorize?*", authorize)
    editor.route("https://auth.example.test/oauth2/token", tokens)
    editor.route("**/api/designs", designs)
    editor.route("**/api/designs/*", lambda r: r.fulfill(json={"design": {**stored, "created_at": "x", "updated_at": "x"}}))

    editor.goto(site + "editor.html?open=fuzz", wait_until="domcontentloaded")
    editor.wait_for_selector(".bom")
    editor.click("#save")
    editor.wait_for_url("**/editor.html")
    editor.wait_for_function("document.querySelector('#status').textContent === 'Saved to your account.'")
    assert stored["name"] == lessons.load("fuzz")[0]["title"]
    assert set(stored["doc"]["parts"]) == set(lessons.load("fuzz")[1]["parts"])
    assert editor.inner_text("#save") == "Saved"

    editor.click("#new")
    editor.click("#open")
    editor.click(f"[data-design='{stored['id']}']")
    editor.wait_for_function("document.querySelector('#status').textContent.startsWith('Opened')")
    assert editor.input_value("#name") == stored["name"]
    assert complete(editor)


def test_every_lesson_links_to_its_circuit_in_the_editor(editor, site):
    editor.goto(site + "learn.html?lesson=fuzz", wait_until="domcontentloaded")
    assert editor.inner_text("#lessontitle").startswith("Module 1 · Lesson 5: ")
    editor.click("text=Open in the editor")
    editor.wait_for_url("**/editor.html")
    editor.wait_for_selector(".bom")
    assert complete(editor)
    editor.reload()  # the draft comes back, not a fresh copy of the lesson
    editor.wait_for_selector(".bom")
    assert editor.input_value("#name") == lessons.load("fuzz")[0]["title"]


# ---------- amps run from the wall ----------

BUSY = """(() => {  // the longest the page has gone without answering, in ms
  window.stuck = 0; let last = performance.now();
  setInterval(() => { const now = performance.now(); window.stuck = Math.max(window.stuck, now - last - 20); last = now; }, 20);
})()"""


def open_amp(page, site, name):
    page.goto(site + f"editor.html?open={name}", wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#status').textContent.startsWith('Opened from the course')")
    assert complete(page), page.inner_text("#problems")


def test_the_course_has_amps_that_run_from_the_wall():
    assert {"champ", "tweed-deluxe", "ac15", "bassman", "valco-15", "whole-amp"} <= set(WALL)


@pytest.mark.parametrize("name", WALL)
def test_an_amp_opens_shows_its_voltages_and_plays_already_warmed_up(editor, site, name):
    """Its supply reads what the lesson's circuit does, it plays, and every knob can be turned while it does."""
    open_amp(editor, site, name)
    _, doc = lessons.load(name)
    rect, pins = next((pid, p) for pid, p in doc["parts"].items() if p["kind"] == "rectifier")
    x, y = draft(editor)["design"]["drawing"]["parts"][rect]["at"]
    editor.click("[data-tool=probe]")
    tap(editor, x, y + 50)
    script = """const C = require("./site/circuit.js"); let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () =>
        process.stdout.write(JSON.stringify(C.operating(JSON.parse(t), {}))));"""
    want = json.loads(subprocess.run(["node", "-e", script], input=json.dumps(lessons.for_browser(name)["circuit"]), text=True,
                                     capture_output=True, check=True, cwd=ROOT).stdout)[pins["pins"]["cathode"]]
    assert want > 200 and float(readings(editor)[0][1].removesuffix(" V")) == pytest.approx(want, rel=2e-3)
    editor.click("#play")
    hear(editor, f"{name} in the editor")
    curve = editor.inner_html("#curve")
    knobs = editor.locator("[data-knob]")
    for i in range(knobs.count()):
        knobs.nth(i).fill("300")
        knobs.nth(i).dispatch_event("change")
        assert complete(editor), f"{name}, knob {i}"
    hear(editor, f"{name} with its knobs turned")
    assert editor.inner_html("#curve") != curve


def test_the_page_answers_while_an_amp_is_worked_out(editor, site):
    editor.add_init_script(BUSY)
    open_amp(editor, site, "whole-amp")
    editor.evaluate("window.stuck = 0")
    pick(editor, "RECT")
    editor.select_option("#f-part", "5Y3GT")  # a new rectifier: the amp has to be switched on again from cold
    assert "Switching the amp on" in editor.inner_text("#problems")
    editor.select_option("#f-part", "EZ81"); editor.select_option("#f-part", "5AR4")  # changed twice more before it's done
    assert complete(editor)
    assert editor.evaluate("window.stuck") < 250  # working it out here would hold the page for most of a second


def test_an_answer_the_drawing_has_moved_on_from_is_dropped(editor, site):
    open_amp(editor, site, "champ")
    pick(editor, "RECT")
    editor.select_option("#f-part", "5AR4")
    editor.click("#undo"); pick(editor, "WALL"); editor.keyboard.press("Delete")
    text = editor.inner_text("#problems")
    assert "A wire ends without connecting" in text
    editor.wait_for_timeout(2500)  # long enough for the answer to come back
    assert editor.inner_text("#problems") == text and "Fix the problems" in editor.text_content("#curve")


SOLVED = """(() => {  // each circuit the page has handed to a worker
  window.docs = []; const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (m, ...rest) { if (m?.doc) window.docs.push(m.doc); return post.call(this, m, ...rest); };
})()"""


def test_an_amp_keeps_its_lessons_step_size_until_its_rewired(editor, site):
    editor.add_init_script(SOLVED)
    steps = lambda: editor.evaluate("window.docs.at(-1).oversample ?? null")
    open_amp(editor, site, "champ")
    assert steps() == 3
    editor.reload()  # from the draft
    assert complete(editor) and steps() == 3
    x, y = draft(editor)["design"]["drawing"]["parts"]["SPK"]["from"]
    editor.click("[data-tool=resistor]"); tap(editor, x + 100, y + 30, turn=True)  # another load across the speaker: rewired
    editor.click("[data-tool=wire]"); tap(editor, x, y); tap(editor, x + 100, y)
    editor.click("[data-tool=ground]"); tap(editor, x + 100, y + 60)
    assert complete(editor), editor.inner_text("#problems")
    assert steps() is None  # stepped as finely as any new circuit


def test_draw_a_supply_from_the_wall(editor):
    """Guitar, a tube stage, and a supply for it made from the wall: every part from the toolbar."""
    def put(tool, x, y):
        editor.click(f"[data-tool={tool}]"); tap(editor, x, y)

    def wire(*points):
        editor.click("[data-tool=wire]")
        for p in points:
            tap(editor, *p)
        editor.keyboard.press("Escape")

    put("mains", 100, 460); put("powertx", 220, 460); put("rectifier", 400, 460); put("choke", 540, 440)
    wire((100, 430), (180, 430)); wire((100, 490), (180, 490)); put("ground", 100, 490); put("ground", 260, 460)
    wire((260, 400), (350, 400), (350, 460)); wire((260, 520), (450, 520), (450, 460))
    assert "Tubes need" not in editor.inner_text("#problems")
    parts = draft(editor)["design"]["parts"]
    assert {p["kind"] for p in parts.values()} == {"input", "mains", "transformer", "rectifier"}
    assert parts["WALL1"]["value"] == 120 and parts["PT1"]["windings"] == ["primary", "high1", "high2"]
    script = """const X = require("./site/schematic.js"); let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => {
        const j = JSON.parse(t); process.stdout.write(JSON.stringify(X.connect(j.drawing, j.parts).net)); });"""
    legs = {"transformer": [0] * 6, "rectifier": {"plate1": 0, "plate2": 0, "cathode": 0}}
    job = {"drawing": draft(editor)["design"]["drawing"], "parts": {k: {**p, "pins": legs.get(p["kind"], [0, 0])} for k, p in parts.items()}}
    net = json.loads(subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT).stdout)
    assert net["WALL1.0"] == net["PT1.0"] and net["PT1.3"] == net["PT1.4"] == net["WALL1.1"] == "gnd"
    assert net["PT1.2"] == net["V1.plate1"] and net["PT1.5"] == net["V1.plate2"]
    pick(editor, "WALL1")
    editor.select_option("#f-value", "230"); editor.select_option("#f-freq", "50")
    assert draft(editor)["design"]["parts"]["WALL1"]["freq"] == 50
    editor.select_option("#f-value", "120"); editor.select_option("#f-freq", "60")

    # a reservoir after the rectifier, the choke, then a triode fed from the supply through its plate resistor
    editor.click("[data-tool=capacitor]"); tap(editor, 400, 560, turn=True)
    editor.select_option("#f-type", "high voltage electrolytic"); editor.select_option("#f-value", label="33µF")
    wire((400, 510), (400, 530)); put("ground", 400, 590)
    wire((400, 510), (470, 510), (470, 410), (500, 410)); put("label", 500, 470)
    put("triode", 700, 300)
    editor.click("[data-tool=resistor]"); tap(editor, 700, 220, turn=True); editor.select_option("#f-value", label="100kΩ")
    put("label", 700, 190)
    editor.click("[data-tool=resistor]"); tap(editor, 700, 380, turn=True); editor.select_option("#f-value", label="1.5kΩ")
    put("ground", 700, 410)
    wire((60, 300), (650, 300)); wire((700, 250), (900, 270))
    assert complete(editor), editor.inner_text("#problems")
    editor.click("[data-tool=probe]"); tap(editor, 400, 510); tap(editor, 700, 250)
    supply, plate = (float(r[1].removesuffix(" V")) for r in readings(editor))
    assert 400 < supply < 500 and 150 < plate < supply - 50  # 702 V across both halves with next to no load, and a 12AX7 at rest
    editor.click("#play")
    hear(editor, "a tube stage and its supply, drawn from scratch")


# ---------- the probe ----------

def ngspice_volts(name, points):
    """What ngspice says each point sits at with no signal (its DC operating point)."""
    from engine import circuit
    text = circuit.netlist(circuit.load(name)) + ".control\nop\nprint " + " ".join(f"v({p})" for p in points) + "\n.endc\n.end\n"
    work = ROOT / ".work"
    work.mkdir(exist_ok=True)
    (work / f"probe_{name}.cir").write_text(text)
    out = subprocess.run(["ngspice", "-b", str(work / f"probe_{name}.cir")], capture_output=True, text=True).stdout
    return {p: float(next(l for l in out.splitlines() if l.strip().startswith(f"v({p})")).split("=")[1]) for p in points}


def probe_transistor(page, site):
    """Open the clean boost and touch the probe to Q1's collector, base and emitter."""
    page.goto(site + "editor.html?open=clean-boost", wait_until="domcontentloaded")
    page.wait_for_selector(".bom")
    x, y = draft(page)["design"]["drawing"]["parts"]["Q1"]["at"]
    at = sheet(page)
    page.click("[data-tool=probe]")
    for point in [(x + 20, y - 50), (x - 30, y), (x + 20, y + 50)]:
        page.mouse.move(*at(*point))
        page.mouse.click(*at(*point))
    return at


def readings(page):
    rows = page.locator("#readout tbody tr")
    return [[c.strip() for c in rows.nth(i).locator("td").all_inner_texts()[:4]] for i in range(rows.count())]


def test_the_probe_reads_what_ngspice_reads(editor, site):
    probe_transistor(editor, site)
    want = ngspice_volts("clean-boost", ["c", "b", "e"])
    got = readings(editor)
    assert [r[0] for r in got] == ["A", "B", "C"]
    for (letter, shown, _, touching), (point, volts) in zip(got, want.items()):
        assert float(shown.removesuffix(" V")) == pytest.approx(volts, abs=0.006), (letter, point)
    assert got[0][3].startswith("Q1 collector") and "Q1 base" in got[1][3] and got[2][3].startswith("Q1 emitter")
    assert editor.locator("#sheet .probe").count() == 3  # each reading is on the drawing too


def test_listening_at_the_probe_like_a_signal_tracer(editor, site):
    probe_transistor(editor, site)
    editor.click("[data-listen='0']")
    assert "Listening at probe A" in editor.inner_text("#listening")
    hear(editor, "listening at the clean boost's collector")
    editor.click("#listening [data-listen=out]")
    assert editor.inner_text("#listening") == ""
    hear(editor, "back at Out")


def test_the_probe_goes_only_where_something_is_drawn(editor, site):
    at = probe_transistor(editor, site)
    w, h = editor.evaluate("[document.getElementById('sheet').viewBox.baseVal.width, document.getElementById('sheet').viewBox.baseVal.height]")
    editor.mouse.click(*at(w - 15, h - 15))  # empty paper, in the corner
    assert "Touch the probe to a wire, a pin or a label" in editor.inner_text("#status")
    assert len(readings(editor)) == 3
    x, y = draft(editor)["design"]["drawing"]["parts"]["Q1"]["at"]
    editor.mouse.click(*at(x - 30, y))  # touching a reading again takes the probe off
    assert [r[0] for r in readings(editor)] == ["A", "B"]
    editor.keyboard.press("Escape")
    editor.click("[data-unprobe='0']")
    assert len(readings(editor)) == 1


def test_the_meter_measures_with_the_power_off(editor, site):
    """Resistance and the diode test on the Tube Screamer: in-circuit, the way a tech would."""
    from tests.test_practice import pin_points
    editor.goto(site + "editor.html?open=tube-screamer", wait_until="domcontentloaded")
    editor.wait_for_selector(".bom")
    where = pin_points(editor, "tube-screamer")
    editor.keyboard.press("m")
    editor.click("[data-mode=ohms]")
    assert "Power off" in editor.inner_text("#readout")
    editor.evaluate("window.scrollTo(0, 0)")
    at = sheet(editor)
    editor.mouse.click(*at(*where["RF.0"]))
    editor.mouse.click(*at(*where["RF.1"]))
    assert editor.inner_text("#readout .display") == "47.2 kΩ"  # under its 51 kΩ: other parts sit in parallel
    editor.click("[data-mode=diode]")
    editor.evaluate("window.scrollTo(0, 0)")
    editor.mouse.click(*at(*where["D1.0"]))
    editor.mouse.click(*at(*where["D1.1"]))
    assert editor.inner_text("#readout .display") == "0.575 V"
    editor.click("[data-swap]")
    assert editor.inner_text("#readout .display") == "0.575 V"  # two diodes back to back: one conducts either way
    assert editor.locator("#sheet .lead").count() == 2
