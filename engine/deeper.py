"""'Dig deeper' sections: the datasheet-level layer, folded away under a lesson's step, a meter task or a
repaired fault. This checks them, and gets them ready for the page, the same way wherever they appear.
A lesson's sections can also ask a question: a textbook answer to work out, which the simulator checks.
site/deeper.js shows them, and tests/test_lessons.py and tests/test_bench_deeper.py hold their figures to the simulator."""
from engine import circuit
from engine.circuit import CircuitError, number

UNITS = {"hz", "pct", "db", "ohms", "farads", "n", "volts", "times"}  # what a question can ask for
QUESTION = {"ask", "answer", "unit", "check", "agree", "within", "explain", "set"}
NONE = "none"  # `sources: none`: our own explanation, which cites nothing. The page says so


def settings(doc):
    """What a lesson or a check can set in a circuit, and a function that refuses a model the library doesn't have."""
    parts = doc["parts"]
    allowed = set(parts) | {pid + ".track" for pid, p in parts.items() if p["kind"] == "pot"}  # an input's "value" is how hard it pushes
    swappable = {pid: p["kind"] for pid, p in parts.items() if p["kind"] in ("transistor", "diode", "triode", "pentode", "rectifier")}
    allowed |= {pid + ".model" for pid in swappable}
    allowed |= {pid + ".off" for pid, p in parts.items() if p["kind"] == "mains"}  # seconds until the wall is switched off
    library = circuit.models()

    def known(key, value):  # a part swapped for one the models file doesn't have
        if key.endswith(".model") and str(value) not in library[swappable[key[:-6]]]:
            raise CircuitError(f"{key}: there's no {swappable[key[:-6]]} model {value!r}")
    return allowed, known


def nums(d):
    """Settings as the page wants them: "430k" -> 430000.0"""
    return {k: (str(v) if k.endswith(".model") else number(v)) for k, v in (d or {}).items()}


def check_question(q, at, allowed, known):
    if not isinstance(q, dict):
        raise CircuitError(f"{at}: a question is ask, answer, unit, check and explain")
    for key in ("ask", "answer", "unit", "check", "explain"):
        if key not in q:
            raise CircuitError(f"{at}: a question needs {key}")
    if set(q) - QUESTION:
        raise CircuitError(f"{at}: a question doesn't take {', '.join(sorted(set(q) - QUESTION))}")
    if q["unit"] not in UNITS:
        raise CircuitError(f"{at}: unit must be one of {', '.join(sorted(UNITS))}")
    for pid, value in (q.get("set") or {}).items():
        if pid not in allowed:
            raise CircuitError(f"{at}: the question sets {pid}, which isn't in the circuit")
        known(pid, value)


def check(holders, sources, doc, questions=False):
    """holders: (where, its `deeper:` list) for everything in the file that can carry sections. Each section needs
    a title, text and sources (`sources: none` if it has none, so it's never left out by accident), and every source
    in the file has to be cited by one. `questions`: whether a section can ask one, as a lesson's can: one per holder."""
    allowed, known = settings(doc)
    sources, cited = sources or {}, set()
    for where, sections in holders:
        if sections is not None and not (isinstance(sections, list) and all(isinstance(d, dict) for d in sections)):
            raise CircuitError(f"{where}: deeper is a list of sections, each with a title, text and sources")
        if sum("question" in d for d in sections or []) > 1:
            raise CircuitError(f"{where}: only one of its deeper sections can ask a question")
        for d in sections or []:
            at = f"{where}, dig deeper {d.get('title', '?')!r}"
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
                        if pid not in allowed:
                            raise CircuitError(f"{at}: a check sets {pid}, which isn't in the circuit")
                        known(pid, s[pid])
            if "question" in d:
                if not questions:
                    raise CircuitError(f"{at}: only a lesson's sections can ask a question")
                check_question(d["question"], at, allowed, known)
            if not d.get("sources"):
                raise CircuitError(f"{at}: say where it comes from (sources:), or sources: none if it cites nothing")
            if d["sources"] == NONE:
                continue
            if not isinstance(d["sources"], list):
                raise CircuitError(f"{at}: sources is a list of keys, or none")
            for ref in d["sources"]:
                if ref not in sources:
                    raise CircuitError(f"{at}: cites {ref}, which isn't under the file's sources")
                cited.add(ref)
    if set(sources) - cited:
        raise CircuitError(f"sources never cited: {', '.join(sorted(set(sources) - cited))}")


def for_browser(sections):
    return [{**d, "sources": [] if d["sources"] == NONE else d["sources"],
             **({"question": {**d["question"], "set": nums(d["question"].get("set"))}} if "question" in d else {}),
             "checks": [{**c, "set": nums(c.get("set")), "compare": nums(c.get("compare"))}
                        for c in d.get("checks") or []]} for d in sections]
