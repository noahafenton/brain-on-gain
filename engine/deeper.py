"""'Dig deeper' sections: the datasheet-level layer, folded away under a lesson's step, a meter task or a
repaired fault. This checks them, and gets them ready for the page, the same way wherever they appear.
site/deeper.js shows them, and tests/test_lessons.py and tests/test_bench_deeper.py hold their figures to the simulator."""
from engine import circuit
from engine.circuit import CircuitError, number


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


def check(holders, sources, doc):
    """holders: (where, its `deeper:` list) for everything in the file that can carry sections. Each section needs
    a title, text and sources, and every source in the file has to be cited by one."""
    allowed, known = settings(doc)
    sources, cited = sources or {}, set()
    for where, sections in holders:
        if sections is not None and not (isinstance(sections, list) and all(isinstance(d, dict) for d in sections)):
            raise CircuitError(f"{where}: deeper is a list of sections, each with a title, text and sources")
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
            if not d.get("sources"):
                raise CircuitError(f"{at}: say where it comes from (sources:)")
            for ref in d["sources"]:
                if ref not in sources:
                    raise CircuitError(f"{at}: cites {ref}, which isn't under the file's sources")
                cited.add(ref)
    if set(sources) - cited:
        raise CircuitError(f"sources never cited: {', '.join(sorted(set(sources) - cited))}")


def for_browser(sections):
    return [{**d, "checks": [{**c, "set": nums(c.get("set")), "compare": nums(c.get("compare"))}
                             for c in d.get("checks") or []]} for d in sections]
