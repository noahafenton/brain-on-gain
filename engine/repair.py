"""Read a repair bench (circuits/<name>/repair.yaml), check it against its circuit, and turn it
into JSON for the editor's repair mode.

A repair bench is a list of faults in one circuit, each with what the customer says, a hint, and
the explanation shown once it's fixed, plus the points a service manual would print voltages at.
site/faults.js does the breaking; tests/test_repair.py makes sure every fault can be found by
measuring and that what the text says about it is what the simulator shows. A fault can carry
`deeper:` sections (engine/deeper.py). They can name the fault, so the page only shows them once
it's fixed."""
import yaml

from engine import circuit, deeper
from engine.circuit import CIRCUITS, CircuitError, number

FAULTS = {  # which kinds of part each fault can happen to (as in site/faults.js)
    "open": {"resistor", "pot", "capacitor", "transistor", "diode", "opamp"},
    "short": {"capacitor", "diode", "transistor"},
    "value": {"resistor", "capacitor", "pot"},
    "low": {"battery"},
}
PINS = {"transistor": {"collector", "base", "emitter"}, "opamp": {"plus", "minus", "out"}}


def names():
    return sorted(p.parent.name for p in CIRCUITS.glob("*/repair.yaml"))


def load(name):
    bench = yaml.safe_load((CIRCUITS / name / "repair.yaml").read_text())
    doc = circuit.load(name)
    check(bench, doc)
    return bench, doc


def pin_ok(doc, ref):
    pid, _, pin = ref.partition(".")
    part = doc["parts"].get(pid)
    if not part:
        return False
    pins = part["pins"]
    return pin in pins if isinstance(pins, dict) else pin.isdigit() and int(pin) < len(pins)


def check(bench, doc):
    if not isinstance(bench.get("noun", "pedal"), str) or not bench.get("noun", "pedal").strip():
        raise CircuitError("noun: what's on the bench, in a word or two (like \"boost\")")
    for key in ("title", "summary", "intro"):
        if not str(bench.get(key, "")).strip():
            raise CircuitError(f"the repair bench needs a {key}")
    for ref in bench.get("reference") or []:
        if not pin_ok(doc, ref.get("pin", "")) or not ref.get("name"):
            raise CircuitError(f"reference {ref}: needs a pin in the circuit (like Q1.base) and a name")
    if "deeper" in bench:
        raise CircuitError("deeper: goes under the fault it's about, which keeps it hidden until that's fixed")
    faults = bench.get("faults") or []
    if not faults:
        raise CircuitError("the repair bench has no faults")
    for i, f in enumerate(faults, 1):
        where = f"fault {i} ({f.get('part')})"
        part = doc["parts"].get(f.get("part"))
        if not part:
            raise CircuitError(f"{where}: no such part")
        if part.get("stand_in") or part["kind"] == "input":
            raise CircuitError(f"{where}: {f['part']} isn't in the pedal, so it can't be the fault")
        if f.get("fault") not in FAULTS:
            raise CircuitError(f"{where}: the fault must be one of {', '.join(FAULTS)}")
        if part["kind"] not in FAULTS[f["fault"]]:
            raise CircuitError(f"{where}: a {part['kind']} can't be '{f['fault']}'")
        if f["fault"] in ("value", "low"):
            if "value" not in f or not number(f["value"]) > 0:
                raise CircuitError(f"{where}: says what value is there instead")
        elif "value" in f:
            raise CircuitError(f"{where}: only a wrong value or a low battery has a value")
        for other in f.get("accept") or []:  # another part whose replacement fixes it too: the other half of a dual chip
            if other not in doc["parts"]:
                raise CircuitError(f"{where}: accept {other}: no such part")
        for m in f.get("meter") or []:  # power-off readings: { ohms|diode|continuity: [red, black], reads: value or OL }
            mode = next((k for k in ("ohms", "diode", "continuity") if k in m), None)
            leads = m.get(mode) if mode else None
            if not mode or not isinstance(leads, list) or len(leads) != 2 or not all(pin_ok(doc, x) for x in leads) or "reads" not in m:
                raise CircuitError(f"{where}: meter {m}: needs ohms, diode or continuity across two pins, and what it reads")
        for key in ("shows", "signal"):
            for ref in f.get(key) or {}:
                if not pin_ok(doc, ref):
                    raise CircuitError(f"{where}: {key} {ref}: no such pin")
        for key in ("complaint", "hint", "explain"):
            if not str(f.get(key, "")).strip():
                raise CircuitError(f"{where}: needs a {key}")
    deeper.check([(f"fault {i} ({f['part']})", f.get("deeper")) for i, f in enumerate(faults, 1)], bench.get("sources"), doc)


def for_browser(name):
    bench, _ = load(name)
    fault = lambda f: {"part": f["part"], "fault": f["fault"], **{k: " ".join(str(f[k]).split()) for k in ("complaint", "hint", "explain")},
                       **({"value": float(number(f["value"]))} if "value" in f else {}),
                       **({"accept": f["accept"]} if f.get("accept") else {}),
                       **({"deeper": deeper.for_browser(f["deeper"])} if f.get("deeper") else {})}
    return {"name": name, "title": bench["title"], "noun": bench.get("noun", "pedal"), "summary": " ".join(bench["summary"].split()),
            "intro": " ".join(bench["intro"].split()), "reference": bench.get("reference") or [],
            "faults": [fault(f) for f in bench["faults"]], "sources": bench.get("sources") or {}}
