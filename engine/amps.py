"""The amps and pedals you can compare your own with (circuits/amps.yaml), as JSON for amps.html.

Each one is a course circuit under a plain description. Only what the page needs goes out: the parts,
the drawing, and nothing that names a maker (`BRANDS`, which tests/test_amps.py also holds the finished files to)."""
import json
import re

import yaml

from engine import lesson as lessons
from engine.circuit import CIRCUITS, CircuitError

BRANDS = re.compile(r"\b(fender|vox|gretsch|valco|marshall|supro|national|pro\s?co|rat|ibanez|tube screamer|dallas|arbiter|fuzz face"
                    r"|champ|deluxe|bassman|twin|princeton|ac-?15|ac-?30|jmi|5f1|5e3|5f6(-a)?|ab763|6159|ts-?808|ts-?9)\b", re.I)
NEEDS = ("id", "circuit", "name", "era", "knobs", "spot")


def load():
    plan = yaml.safe_load((CIRCUITS / "amps.yaml").read_text())
    seen = set()
    for item in plan["amps"] + plan["pedals"]:
        for key in NEEDS:
            if not str(item.get(key, "")).strip():
                raise CircuitError(f"amps.yaml: {item.get('id')} needs {key}")
        if item["id"] in seen:
            raise CircuitError(f"amps.yaml: two entries are called {item['id']}")
        seen.add(item["id"])
        if bool(item.get("skip")) != bool(item.get("skipped")):
            raise CircuitError(f"amps.yaml: {item['id']}: skip and skipped go together")
        if named := BRANDS.search(json.dumps(item | {"circuit": ""}, ensure_ascii=False)):
            raise CircuitError(f"amps.yaml: {item['id']} names a maker or model: {named[0]}")
    return plan


def index():
    """What the page's list shows: every entry, without its circuit."""
    show = lambda item: {k: v for k, v in item.items() if k not in ("circuit", "skip", "skipped")}
    plan = load()
    return {kind: [show(i) for i in plan[kind]] for kind in ("amps", "pedals")}


def for_browser(item):
    """One amp: its description, and its circuit and drawing with every explanation left out."""
    lesson = lessons.for_browser(item["circuit"])
    parts = {}
    for pid, part in lesson["circuit"]["parts"].items():
        parts[pid] = {k: v for k, v in part.items() if k not in ("why", "stand_in")}
        if part.get("stand_in"):
            parts[pid]["stand_in"] = True
        if part["kind"] == "transformer":  # some are our own models, named after the amp
            parts[pid]["model"] = {**part["model"], "name": re.sub(r"^AC15-", "", part["model"]["name"])}
    circuit = {"parts": parts, "output": lesson["circuit"]["output"]}
    drawing = {k: v for k, v in lesson["drawing"].items() if k in ("size", "wires", "dots", "grounds", "labels", "text", "boxes", "parts")}
    known = {n for p in parts.values() for n in (p["pins"] if isinstance(p["pins"], list) else p["pins"].values())}
    if wrong := set(item.get("skip", [])) - known:
        raise CircuitError(f"amps.yaml: {item['id']} skips {', '.join(sorted(wrong))}, which isn't in its circuit")
    about = {k: v for k, v in item.items() if k != "circuit"}
    return {**about, "circuit": circuit, "drawing": drawing, "lesson": item["circuit"]}


def write(folder):
    folder.mkdir()
    plan = load()
    (folder / "index.json").write_text(json.dumps(index(), ensure_ascii=False))
    for item in plan["amps"] + plan["pedals"]:
        (folder / f"{item['id']}.json").write_text(json.dumps(for_browser(item), ensure_ascii=False))
