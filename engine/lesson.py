"""Read a lesson (circuits/<name>/lesson.yaml) and the course plan (circuits/course.yaml),
check that everything they mention exists, and turn them into JSON for the site.

A lesson is steps of plain text plus a few kinds of instruction: which parts to highlight,
which knobs to offer, what to compare against, and questions with a textbook answer that the
simulator checks. tests/test_lessons.py makes sure every number a lesson states is true."""
import functools
import json

import yaml

from engine import circuit
from engine.circuit import CIRCUITS, CircuitError, number

DEPTHS = {"both", "player", "engineer"}
UNITS = {"hz", "pct", "db", "ohms", "farads", "n", "volts", "times"}
SCOPE_RATE = 24000  # samples a second on the page's scope (site/lessonkit.js), unless a scope says


def load(name):
    """A lesson and its circuit: the one beside it, or another lesson's, named by `circuit:`."""
    lesson = yaml.safe_load((CIRCUITS / name / "lesson.yaml").read_text())
    doc = circuit.load(lesson.get("circuit", name))
    check(lesson, doc)
    return lesson, doc


def check(lesson, doc):
    parts = doc["parts"]
    knobs = {pid for pid, p in parts.items() if p["kind"] == "pot"}
    settable = set(parts) | {k + ".track" for k in knobs}  # an input's "value" is how hard it pushes
    swappable = {pid: p["kind"] for pid, p in parts.items() if p["kind"] in ("transistor", "diode", "triode", "pentode", "rectifier")}
    settable |= {pid + ".model" for pid in swappable}
    settable |= {pid + ".off" for pid, p in parts.items() if p["kind"] == "mains"}  # seconds until the wall is switched off
    library = circuit.models()

    def known(key, value):  # a part swapped for one the models file doesn't have
        if key.endswith(".model") and str(value) not in library[swappable[key[:-6]]]:
            raise CircuitError(f"{key}: there's no {swappable[key[:-6]]} model {value!r}")
    where = lambda step: f"step {step.get('id', '?')}"
    for pid, c in (lesson.get("controls") or {}).items():
        if "choices" in c:  # buttons that each set several things at once
            for label, change in c["choices"]:
                for key in change:
                    if key not in settable:
                        raise CircuitError(f"control {pid}, choice {label}: sets {key}, which isn't in the circuit")
                    known(key, change[key])
            continue
        if pid not in settable:
            raise CircuitError(f"control {pid}: no such part")
        if number(c["min"]) >= number(c["max"]):
            raise CircuitError(f"control {pid}: min must be below max")
    for at, tone in [("lesson", lesson.get("tone"))] + [(s["id"], s.get("tone")) for s in lesson["steps"]]:
        for f in ([] if tone is None else tone if isinstance(tone, list) else [tone]):
            if not isinstance(f, int) or f <= 0 or 48000 % f:
                raise CircuitError(f"{at}: a tone must be a whole number of Hz that divides 48000 evenly, not {f}")
    nodes = {n for p in parts.values() for n in (p["pins"].values() if isinstance(p["pins"], dict) else p["pins"])}
    wall = any(p["kind"] == "mains" for p in parts.values())
    if lesson.get("listen", "dry") not in ("dry", "distorted", "none"):
        raise CircuitError("listen must be dry, distorted or none")
    for step in lesson["steps"]:  # a scope: the circuit over time, from switching on
        scope = {**lesson["scope"], **step.get("scope", {})} if lesson.get("scope") else step.get("scope")  # a step's adds to the lesson's
        if wall and not scope and lesson.get("listen") == "none":  # nothing to hear and no curve worth showing: only the supply's voltages over time
            raise CircuitError(f"{where(step)}: a supply with nothing to hear is shown on a scope: give the lesson or step a scope")
        if not scope:
            continue
        seconds, rate = float(scope.get("seconds", 0)), float(scope.get("rate", SCOPE_RATE))
        if not 1000 <= rate <= SCOPE_RATE:
            raise CircuitError(f"{where(step)}: a scope samples from 1000 to {SCOPE_RATE} times a second")
        if not 0 < seconds * rate <= 6 * SCOPE_RATE:  # what the page can work out quickly: 6 s at the full rate
            raise CircuitError(f"{where(step)}: a scope runs for more than 0 and at most {6 * SCOPE_RATE / rate:g} seconds at {rate:g} samples a second")
        hook = scope.get("connect")
        if hook:  # resistors clipped on partway through, like a discharge tool
            if not 0 < float(hook.get("at", 0)) < seconds:
                raise CircuitError(f"{where(step)}: the scope connects its parts at a time inside its {seconds} seconds")
            for pid in hook.get("parts") or []:
                if parts.get(pid, {}).get("kind") != "resistor":
                    raise CircuitError(f"{where(step)}: the scope can only clip on resistors, and {pid} isn't one")
            if not hook.get("parts"):
                raise CircuitError(f"{where(step)}: say which parts the scope connects")
            step_set = {**(step.get("set") or {})}
            for pid, p in parts.items():  # the run carries on from where it stopped: the wall must be off by then
                if p["kind"] == "mains" and float(step_set.get(pid + ".off", float("inf"))) > float(hook["at"]):
                    raise CircuitError(f"{where(step)}: switch {pid} off (set {pid}.off) before the scope connects anything")
        window = scope.get("window", [max(0, seconds - .05), seconds])
        if not 0 <= window[0] < window[1] <= seconds:
            raise CircuitError(f"{where(step)}: the scope's window must sit inside its {seconds} seconds")
        for n in scope.get("show", []):
            if n not in nodes or n == circuit.GROUND:
                raise CircuitError(f"{where(step)}: the scope shows {n}, which isn't a point in the circuit")
        if not scope.get("show"):
            raise CircuitError(f"{where(step)}: say which points the scope shows")
    ids = [s["id"] for s in lesson["steps"]]
    if len(ids) != len(set(ids)):
        raise CircuitError("two steps share an id")
    for step in lesson["steps"]:
        if step.get("depth", "both") not in DEPTHS:
            raise CircuitError(f"{where(step)}: depth must be one of {', '.join(sorted(DEPTHS))}")
        for pid in step.get("parts", []):
            if pid not in parts:
                raise CircuitError(f"{where(step)}: highlights {pid}, which isn't in the circuit")
        for pid in step.get("controls", []):
            if pid not in (lesson.get("controls") or {}):
                raise CircuitError(f"{where(step)}: offers {pid}, which has no entry under controls")
        settings = [step.get("set", {}), (step.get("compare") or {}).get("settings", {}), (step.get("predict") or {}).get("set", {})]
        for s in settings:
            for pid in s:
                if pid not in settable:
                    raise CircuitError(f"{where(step)}: sets {pid}, which isn't in the circuit")
                known(pid, s[pid])
        labels = (step.get("compare") or {}).get("labels")
        if labels is not None and len(labels) != 2:
            raise CircuitError(f"{where(step)}: a comparison needs exactly two labels; quote any label with a comma in it")
        q = step.get("predict")
        if q:
            for key in ("ask", "answer", "unit", "check", "explain"):
                if key not in q:
                    raise CircuitError(f"{where(step)}: a question needs {key}")
            if q["unit"] not in UNITS:
                raise CircuitError(f"{where(step)}: unit must be one of {', '.join(sorted(UNITS))}")
    sources, cited = lesson.get("sources") or {}, set()
    for step in lesson["steps"]:  # "Dig deeper": the datasheet-level layer, folded away at both depths
        for d in step.get("deeper") or []:
            at = f"{where(step)}, dig deeper {d.get('title', '?')!r}"
            if not d.get("title") or not d.get("text"):
                raise CircuitError(f"{at}: needs a title and text")
            table = d.get("table")
            if table:
                if not table.get("head") or any(len(row) != len(table["head"]) for row in table.get("rows") or [[]]):
                    raise CircuitError(f"{at}: every table row needs one cell per heading")
            for c in d.get("checks") or []:
                for key in ("claim", "sim"):
                    if key not in c:
                        raise CircuitError(f"{at}: a check needs {key}")
                for s in (c.get("set") or {}, c.get("compare") or {}):
                    for pid in s:
                        if pid not in settable:
                            raise CircuitError(f"{at}: a check sets {pid}, which isn't in the circuit")
                        known(pid, s[pid])
            if not d.get("sources"):
                raise CircuitError(f"{at}: say where it comes from (sources:)")
            for ref in d["sources"]:
                if ref not in sources:
                    raise CircuitError(f"{at}: cites {ref}, which isn't under the lesson's sources")
                cited.add(ref)
    if set(sources) - cited:
        raise CircuitError(f"sources never cited: {', '.join(sorted(set(sources) - cited))}")
    for pid in (lesson.get("drawing") or {}).get("parts", {}):
        if pid not in parts:
            raise CircuitError(f"drawing: {pid} isn't in the circuit")
    missing = set(parts) - set((lesson.get("drawing") or {}).get("parts", {}))
    if missing:
        raise CircuitError(f"drawing: these parts aren't placed: {', '.join(sorted(missing))}")
    return lesson


def for_browser(name):
    lesson, doc = load(name)
    out = dict(lesson)
    nums = lambda d: {k: (str(v) if k.endswith(".model") else number(v)) for k, v in (d or {}).items()}  # "430k" -> 430000.0
    out["controls"] = {pid: ({**c, "choices": [[label, nums(change)] for label, change in c["choices"]]} if "choices" in c
                             else {**c, "min": number(c["min"]), "max": number(c["max"])})
                       for pid, c in (lesson.get("controls") or {}).items()}
    out["steps"] = []
    for step in lesson["steps"]:
        step = dict(step)
        if "set" in step:
            step["set"] = nums(step["set"])
        if "scope" in step and lesson.get("scope"):  # a step's scope adds to the lesson's: its labels, say
            step["scope"] = {**lesson["scope"], **step["scope"]}
        if (step.get("compare") or {}).get("settings"):
            step["compare"] = {**step["compare"], "settings": nums(step["compare"]["settings"])}
        if (step.get("predict") or {}).get("set"):
            step["predict"] = {**step["predict"], "set": nums(step["predict"]["set"])}
        if step.get("deeper"):
            step["deeper"] = [{**d, "checks": [{**c, "set": nums(c.get("set")), "compare": nums(c.get("compare"))}
                                               for c in d.get("checks") or []]} for d in step["deeper"]]
        out["steps"].append(step)
    out["circuit"] = circuit.for_browser(doc)
    out.setdefault("input_volts", 0.3)
    out["module"], number_in_module = place(name)
    out["number"] = number_in_module or lesson.get("number")
    return out


def course():
    """The course plan: modules of numbered stops, each built one's title and summary filled in
    from its file. Also `lessons`: every stop in order, flat, with its module and number."""
    from engine import repair
    plan = yaml.safe_load((CIRCUITS / "course.yaml").read_text())
    flat = []
    for m, module in enumerate(plan["modules"], 1):
        module["number"] = m
        module["summary"] = " ".join(module["summary"].split())
        for n, item in enumerate(module["lessons"], 1):
            item["module"], item["number"] = m, n
            if item.get("lesson"):
                lesson, _ = load(item["lesson"])
                if lesson.get("number", n) != n:
                    raise CircuitError(f"{item['lesson']}: its lesson.yaml says lesson {lesson['number']}, "
                                       f"but course.yaml puts it at lesson {n} of module {m}")
                item.setdefault("title", lesson["title"])
                item.setdefault("summary", lesson["summary"])
                item["engineer_only"] = bool(lesson.get("engineer_only"))
                item["href"] = f"learn.html?lesson={item['lesson']}"
            elif item.get("practice"):  # meter practice, in the editor
                from engine import practice
                drill, _ = practice.load(item["practice"])
                item.setdefault("title", drill["title"])
                item.setdefault("summary", drill["summary"])
                item["tasks"] = len(drill["tasks"])
                item["href"] = f"editor.html?practice={item['practice']}"
            elif item.get("repair"):  # a repair bench, in the editor
                bench, _ = repair.load(item["repair"])
                item.setdefault("title", bench["title"])
                item.setdefault("summary", bench["summary"])
                item["faults"] = len(bench["faults"])
                item["href"] = f"editor.html?repair={item['repair']}"
            item["summary"] = " ".join(str(item.get("summary", "")).split())
            if not item.get("title"):
                raise CircuitError(f"module {m}, stop {n}: needs a title")
            flat.append(item)
    plan["lessons"] = flat
    return plan


@functools.cache
def place(name):
    """(module, number) of a lesson in the course."""
    for item in course()["lessons"]:
        if item.get("lesson") == name:
            return item["module"], item["number"]
    return None, None


if __name__ == "__main__":
    import sys
    print(json.dumps(for_browser(sys.argv[1]), indent=1, ensure_ascii=False)[:3000])
