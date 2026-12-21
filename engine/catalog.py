"""The parts catalog (circuits/catalog.yaml): which values and part numbers exist, whether a circuit's
parts are all real, and the parts list (bill of materials) for a circuit."""
import math
from collections import OrderedDict
from functools import lru_cache

import yaml

from engine.circuit import CIRCUITS, CircuitError, models, number, opamp_model, transformer, tube

SEMICONDUCTORS = ("diode", "transistor", "opamp")
NUMBERED = SEMICONDUCTORS + ("triode", "pentode", "rectifier", "transformer")  # bought by part number, each tied to a simulation model
LIMIT = 1e-6  # values match when they agree to a millionth


@lru_cache
def load():
    return yaml.safe_load((CIRCUITS / "catalog.yaml").read_text())


def series_values(name, low, high):
    """Every value of an E series from low to high, rounded the way they're printed."""
    steps, out = load()["series"][name], []
    for decade in range(math.floor(math.log10(low)) - 1, math.ceil(math.log10(high)) + 1):
        for s in steps:
            v = float(f"{s * 10 ** decade:.3g}")
            if low * (1 - LIMIT) <= v <= high * (1 + LIMIT):
                out.append(v)
    return sorted(set(out))


def type_values(entry):
    """A capacitor type's values: a whole E series between two values, or a list of the ones made."""
    if "values" in entry:
        return [number(v) for v in entry["values"]]
    return series_values(entry["series"], number(entry["from"]), number(entry["to"]))


def values(kind, kind_type=None):
    c = load()
    if kind == "resistor":
        r = c["resistor"]
        if kind_type:  # a bigger resistor: `type: 2 W`
            return type_values(r["types"][kind_type])
        return series_values(r["series"], number(r["from"]), number(r["to"]))
    if kind == "capacitor":
        types = [kind_type] if kind_type else list(c["capacitor"])
        return sorted({v for t in types for v in type_values(c["capacitor"][t])})
    if kind in ("pot", "battery"):
        return [number(v) for v in c[kind]["values"]]
    raise ValueError(f"{kind} has part numbers, not values")


def same(a, b):
    return abs(a - b) <= LIMIT * max(abs(a), abs(b))


def capacitor_type(part):
    """Ceramic below 1 nF, film from 1 nF to 1 µF, electrolytic above, unless the part says otherwise."""
    if part.get("type"):
        return part["type"]
    v = number(part["value"])
    return "ceramic" if v < 1e-9 * (1 - LIMIT) else "film" if v <= 1e-6 * (1 + LIMIT) else "electrolytic"


def part_number(part):
    """The catalog part a diode, transistor or op amp stands for."""
    kind, c = part["kind"], load()
    if part.get("part"):
        if part["part"] not in c[kind]:
            raise CircuitError(f"there's no {kind} {part['part']!r} in the catalog")
        return part["part"]
    for name, entry in c[kind].items():
        if str(entry["model"]) == str(part.get("model")):
            return name
    raise CircuitError(f"no {kind} in the catalog uses the model {part.get('model')!r}")


PIN_COUNT = {"to92": 3, "dip8": 8, "noval": 9, "octal": 8, "ux4": 4, "pot": 3}


def pinout(part):
    """How to find each of a circuit part's pins on the real part, or None if the catalog doesn't say:
    the package, which numbered pin each circuit pin is, what the other pins are, and any warning."""
    kind, c = part["kind"], load()
    if kind == "pot":
        entry = c["pot"]
    elif kind in NUMBERED and is_part(part):
        entry = c[kind][part_number(part)]
    else:
        return None
    if "package" not in entry:
        return {"note": entry["pin_note"].strip()} if entry.get("pin_note") else None
    out = {"package": {"id": entry["package"], **c["packages"][entry["package"]]}, "pins": entry["pins"],
           "channels": entry.get("channels", 1)}
    if entry.get("other"):
        out["other"] = {str(k): v for k, v in entry["other"].items()}
    if entry.get("pin_note"):
        out["note"] = entry["pin_note"].strip()
    return out


def pin_problems():
    """Pinouts that don't add up: a circuit pin left out, a pin number used twice or off the package."""
    from engine.circuit import KINDS
    c, problems = load(), []
    entries = [("pot", "pot", c["pot"])] + [(k, name, e) for k in NUMBERED if k not in ("diode", "transformer") for name, e in c[k].items()]  # parts with three or more pins (transformers have colour-coded leads instead)
    for kind, name, e in entries:
        if "package" not in e:
            if not e.get("pin_note"):
                problems.append(f"{name}: says neither where its pins are nor why not (pin_note)")
            continue
        if e["package"] not in c["packages"]:
            problems.append(f"{name}: no package {e['package']!r}")
            continue
        count, twin = PIN_COUNT[c["packages"][e["package"]]["shape"]], e.get("channels", 1) == 2
        names = range(3) if kind == "pot" else KINDS[kind]
        pins = dict(enumerate(e["pins"])) if kind == "pot" else e["pins"]
        if set(pins) != set(names):
            problems.append(f"{name}: pins should be {', '.join(map(str, names))}")
        used = []
        for pin, n in pins.items():
            if twin and isinstance(n, list) and len(n) != 2:
                problems.append(f"{name}: {pin} needs one pin for each half, or one number for a pin both halves share")
            used += n if isinstance(n, list) else [n]
        used += [int(k) for k in e.get("other", {})]
        if sorted(used) != sorted(set(used)):
            problems.append(f"{name}: a pin number is used twice")
        if any(not 1 <= n <= count for n in used):
            problems.append(f"{name}: a pin number is off the {e['package']}")
        if set(used) != set(range(1, count + 1)) and kind != "transistor":
            problems.append(f"{name}: doesn't say what every pin of the {e['package']} is")
    return problems


def is_part(part):
    """Whether a part belongs on a parts list: not the signal source, the ideal 4.5 V reference, the wall socket, or a stand-in."""
    return part["kind"] not in ("input", "source", "mains") and not part.get("stand_in")


def problem(pid, part):
    """Why a part isn't something you can buy, or None."""
    if not is_part(part):
        return None
    kind = part["kind"]
    if kind in NUMBERED:
        try:
            part_number(part)
        except CircuitError as e:
            return f"{pid}: {e}"
        return None
    if kind == "inductor":
        return f"{pid}: the catalog has no inductors yet; mark it stand_in if it stands for something else"
    if kind == "capacitor":
        t = capacitor_type(part)
        if t not in load()["capacitor"]:
            return f"{pid}: capacitors come as {', '.join(load()['capacitor'])}, not {t!r}"
        ok = values("capacitor", t)
    elif kind == "resistor" and part.get("type"):
        if part["type"] not in load()["resistor"].get("types", {}):
            return f"{pid}: resistors come as 1/4 W or {', '.join(load()['resistor']['types'])}, not {part['type']!r}"
        ok = values("resistor", part["type"])
    else:
        ok = values(kind)
    v = number(part["value"])
    if not any(same(v, o) for o in ok):
        nearest = sorted(ok, key=lambda o: abs(math.log(o / v)))[:2]
        return f"{pid}: {part['value']} isn't a value you can buy as a {kind}; the nearest are {', '.join(show(kind, n) for n in sorted(nearest))}"
    if kind == "pot" and part.get("taper", "linear") not in load()["pot"]["tapers"]:
        return f"{pid}: pots come with tapers {', '.join(load()['pot']['tapers'])}"
    return None


def problems(doc):
    return [p for pid, part in doc["parts"].items() if (p := problem(pid, part))]


def show(kind, v):
    """A value the way it's printed on parts and in shop listings: 4.7kΩ, 22nF, A100k, 9 V."""
    def scaled(units):
        for scale, mark in units:
            if v >= scale * (1 - LIMIT):
                return f"{v / scale:.4g}{mark}"
        return f"{v / units[-1][0]:.4g}{units[-1][1]}"
    if kind == "resistor":
        return scaled([(1e6, "M"), (1e3, "k"), (1, "")]) + "Ω"
    if kind == "pot":
        return scaled([(1e6, "M"), (1e3, "k"), (1, "")])
    if kind == "capacitor":
        return scaled([(1e-6, "µ"), (1e-9, "n"), (1e-12, "p")]) + "F"
    if kind == "battery":
        return f"{v:.3g} V"
    return f"{v:.3g}"


def bom(doc):
    """The parts list: one row per distinct part, with how many and which parts in the drawing they are."""
    c, rows = load(), OrderedDict()
    for pid, part in doc["parts"].items():
        if not is_part(part):
            continue
        kind = part["kind"]
        if kind in NUMBERED:
            name = part_number(part)
            entry = c[kind][name]
            key, row = (kind, name), {"part": name, "description": entry["description"], "note": entry.get("note", "")}
            row["per_package"] = entry.get("channels", 1)
        elif kind == "capacitor":
            t = capacitor_type(part)
            entry = c["capacitor"][t]
            v = number(part["value"])
            key, row = (kind, t, round(v, 15)), {"part": show(kind, v), "description": entry["description"], "note": entry.get("note", "")}
        elif kind == "resistor" and part.get("type"):
            entry, v = c["resistor"]["types"][part["type"]], number(part["value"])
            key, row = (kind, part["type"], round(v, 15)), {"part": show(kind, v), "description": entry["description"], "note": entry.get("note", "")}
        elif kind == "pot":
            v, taper = number(part["value"]), part.get("taper", "linear")
            letter = c["pot"]["tapers"][taper]
            key, row = (kind, round(v), taper), {"part": f"{letter}{show(kind, v)}", "description": f"{c['pot']['description']}, {taper} taper", "note": ""}
        else:
            v = number(part["value"])
            key, row = (kind, round(v, 15)), {"part": show(kind, v), "description": c[kind]["description"], "note": ""}
        found = rows.setdefault(key, {"kind": kind, **row, "refs": []})
        found["refs"].append(pid)
    out = []
    for r in rows.values():
        per = r.pop("per_package", 1)
        r["quantity"] = math.ceil(len(r["refs"]) / per)
        if per > 1 and len(r["refs"]) > 1:
            shared = "One chip holds both " + " and ".join(r["refs"]) if len(r["refs"]) == 2 else f"Each chip holds {per} of these"
            r["note"] = (r["note"] + " " if r["note"] else "") + shared + "."
        out.append(r)
    order = ["resistor", "capacitor", "pot", "diode", "transistor", "opamp", "triode", "pentode", "rectifier", "transformer", "battery"]
    return sorted(out, key=lambda r: (order.index(r["kind"]), r["refs"][0]))


def simulation(kind, model):
    """How the browser's solver models a part: the same numbers circuit.for_browser gives it."""
    m = models()[kind][str(model)]
    if kind == "opamp":
        return opamp_model(model, m)
    if kind in ("triode", "pentode", "rectifier"):
        return tube(kind, model)
    if kind == "transformer":
        return transformer(model)
    return {"name": str(model), **{k: (v if isinstance(v, str) else float(v)) for k, v in m.items()}}


def for_browser():
    """Everything the editor needs to offer only real parts, and to simulate the ones it places."""
    c = load()
    return {
        "resistor": {"values": values("resistor"), "description": c["resistor"]["description"],
                     "types": {t: {"values": values("resistor", t), "description": e["description"], "note": e.get("note", "")} for t, e in c["resistor"].get("types", {}).items()}},
        "capacitor": {t: {"values": values("capacitor", t), "description": e["description"], "note": e.get("note", "")} for t, e in c["capacitor"].items()},
        "pot": {"values": values("pot"), "tapers": c["pot"]["tapers"], "description": c["pot"]["description"],
                "package": c["pot"]["package"], "pins": c["pot"]["pins"]},
        "packages": c["packages"],
        "battery": {"values": values("battery"), "description": c["battery"]["description"]},
        **{k: {name: {**e, "model": str(e["model"]), "simulation": simulation(k, e["model"])} for name, e in c[k].items()} for k in NUMBERED},
    }
