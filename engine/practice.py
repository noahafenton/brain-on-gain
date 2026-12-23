"""Read meter practice (circuits/<name>/meter.yaml), check it against its circuit, and turn it
into JSON for the editor's practice mode (editor.html?practice=<name>).

Practice is a list of tasks, each one measurement: a meter setting, where the leads go, what the
meter reads there, the question, and the explanation shown when it's done. tests/test_practice.py
holds every `reads:` to the simulator. A task can carry `deeper:` sections (engine/deeper.py), shown
once it's done."""
import yaml

from engine import circuit, deeper
from engine.circuit import CIRCUITS, CircuitError, number
from engine.repair import pin_ok

MODES = {"volts", "ohms", "diode", "continuity"}


def names():
    return sorted(p.parent.name for p in CIRCUITS.glob("*/meter.yaml"))


def load(name):
    lesson = yaml.safe_load((CIRCUITS / name / "meter.yaml").read_text())
    doc = circuit.load(name)
    check(lesson, doc)
    return lesson, doc


def check(lesson, doc):
    for key in ("title", "summary", "intro"):
        if not str(lesson.get(key, "")).strip():
            raise CircuitError(f"meter practice needs a {key}")
    if "deeper" in lesson:
        raise CircuitError("deeper: goes under the task it's about, which shows it once the measurement is made")
    tasks = lesson.get("tasks") or []
    if not tasks:
        raise CircuitError("meter practice has no tasks")
    for i, t in enumerate(tasks, 1):
        where = f"task {i}"
        if t.get("mode") not in MODES:
            raise CircuitError(f"{where}: mode must be one of {', '.join(sorted(MODES))}")
        if t["mode"] == "volts":
            if not pin_ok(doc, t.get("at", "")):
                raise CircuitError(f"{where}: volts needs at: a pin (like Q1.base)")
        elif not (isinstance(t.get("across"), list) and len(t["across"]) == 2 and all(pin_ok(doc, p) for p in t["across"])):
            raise CircuitError(f"{where}: {t['mode']} needs across: two pins, red lead first")
        if "reads" not in t:
            raise CircuitError(f"{where}: says what the meter reads")
        if t["mode"] == "continuity" and not isinstance(t["reads"], bool):
            raise CircuitError(f"{where}: continuity reads true (a beep) or false")
        for key in ("ask", "explain"):
            if not str(t.get(key, "")).strip():
                raise CircuitError(f"{where}: needs {key}")
    deeper.check([(f"task {i}", t.get("deeper")) for i, t in enumerate(tasks, 1)], lesson.get("sources"), doc)


def reads(t):
    """What a task says the meter shows: a number, OL (as None), or a beep (True/False)."""
    r = t["reads"]
    return r if isinstance(r, bool) else None if r == "OL" else float(number(r))


def for_browser(name):
    lesson, _ = load(name)
    flat = lambda s: " ".join(str(s).split())
    task = lambda t: {"mode": t["mode"], **({"at": t["at"]} if "at" in t else {"across": t["across"]}),
                      "ask": flat(t["ask"]), "explain": flat(t["explain"]),
                      **({"deeper": deeper.for_browser(t["deeper"])} if t.get("deeper") else {})}
    return {"name": name, "title": lesson["title"], "summary": flat(lesson["summary"]), "intro": flat(lesson["intro"]),
            "tasks": [task(t) for t in lesson["tasks"]], "sources": lesson.get("sources") or {}}
