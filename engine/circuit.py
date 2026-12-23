"""Read a circuit file (circuits/<name>/circuit.yaml), check it, and turn it into
the forms the rest of the project uses: an ngspice netlist and JSON for the browser.

One file per circuit is the single description. Lessons, the browser solver and
ngspice all read from it, so they can't drift apart."""
import json
import re
from pathlib import Path

import yaml

CIRCUITS = Path(__file__).resolve().parent.parent / "circuits"
GROUND = "gnd"
SUFFIX = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "µ": 1e-6, "m": 1e-3, "k": 1e3, "M": 1e6, "G": 1e9}  # 1.5 = 1.5 henries

# kind: the pins it must have, in order (a dict for parts with named pins)
KINDS = {
    "resistor": 2, "capacitor": 2, "inductor": 2, "battery": 2, "source": 2, "input": 2,
    "pot": 3,
    "diode": 2,  # [anode, cathode]: current flows from the first to the second
    "opamp": ("plus", "minus", "out", "power"),
    "transistor": ("collector", "base", "emitter"),
    "triode": ("plate", "grid", "cathode"),
    "pentode": ("plate", "screen", "grid", "cathode"),  # beam power tubes (6L6, KT88) too
    "rectifier": ("plate1", "plate2", "cathode"),  # a full-wave rectifier tube: each plate passes current to the cathode only
    "mains": 2,  # the wall socket: value in volts RMS, and `freq` (60 Hz unless it says)
    "transformer": None,  # two pins per winding it uses, start then end of each, in the order of `windings`
}
TUBES = ("triode", "pentode", "rectifier")
NEEDS_VALUE = {"resistor", "capacitor", "inductor", "battery", "source", "pot", "mains"}
LEAK = 1e9  # ohms from each transformer winding to ground, as site/circuit.js
TAPERS = {"linear", "audio", "reverse"}  # B, A and C on a pot's label
SUPPLY_KNEE = 2  # volts: an op amp's supply current fades out below a few of these, as site/circuit.js
SMALLEST_OHMS = 1  # a pot turned all the way still has about an ohm of contact


class CircuitError(ValueError):
    pass


def number(value):
    """'4.7k' -> 4700.0, '220n' -> 2.2e-07, 9 -> 9.0"""
    if isinstance(value, (int, float)):
        return float(value)
    match = re.fullmatch(r"\s*([0-9.]+(?:e[-+]?\d+)?)\s*([pnuµmkMG]?)\s*", str(value))
    if not match:
        raise CircuitError(f"can't read {value!r} as a number")
    return float(match[1]) * SUFFIX.get(match[2], 1)


def load(name):
    return check(yaml.load((CIRCUITS / name / "circuit.yaml").read_text(), Loader=Strict))


class Strict(yaml.SafeLoader):
    """YAML that refuses a key given twice. Plain YAML keeps the last one, so two parts given the same name would
    silently become one."""

    def construct_mapping(self, node, deep=False):
        seen = set()
        for key, _ in node.value:
            k = self.construct_object(key, deep=deep)
            if k in seen:
                raise CircuitError(f"{k} is given twice (line {key.start_mark.line + 1})")
            seen.add(k)
        return super().construct_mapping(node, deep)


def models():
    return yaml.safe_load((CIRCUITS / "models.yaml").read_text())


def check(doc):
    """Catch the mistakes that would otherwise show up as a baffling simulator error."""
    parts = doc.get("parts") or {}
    if not parts:
        raise CircuitError("the circuit has no parts")
    library = models()
    seen = {}
    for pid, p in parts.items():
        kind = p.get("kind")
        if kind not in KINDS:
            raise CircuitError(f"{pid}: unknown kind {kind!r}; use one of {', '.join(KINDS)}")
        want, pins = KINDS[kind], p.get("pins")
        if kind == "transformer":
            if str(p.get("model")) not in library.get("transformer", {}):
                raise CircuitError(f"{pid}: no transformer model {p.get('model')!r} in models.yaml")
            have = library["transformer"][str(p["model"])]["windings"]
            used = p.get("windings", list(have))
            if not used or any(w not in have for w in used):
                raise CircuitError(f"{pid}: windings must be from {', '.join(have)}")
            want = 2 * len(used)
        if isinstance(want, int):
            if not isinstance(pins, list) or len(pins) != want:
                raise CircuitError(f"{pid}: a {kind} needs a list of {want} pins")
            nodes = pins
        else:
            if not isinstance(pins, dict) or set(pins) != set(want):
                raise CircuitError(f"{pid}: a {kind} needs pins named {', '.join(want)}")
            nodes = list(pins.values())
        if kind in NEEDS_VALUE:
            if "value" not in p:
                raise CircuitError(f"{pid}: a {kind} needs a value")
            if number(p["value"]) <= 0 and kind not in ("source",):
                raise CircuitError(f"{pid}: value must be more than zero")
        if kind == "pot" and not 0 <= float(p.get("position", 0.5)) <= 1:
            raise CircuitError(f"{pid}: position must be between 0 and 1")
        if kind == "pot" and p.get("taper", "linear") not in TAPERS:
            raise CircuitError(f"{pid}: taper must be one of {', '.join(sorted(TAPERS))}")
        if "stand_in" in p and not (isinstance(p["stand_in"], str) and p["stand_in"].strip()):
            raise CircuitError(f"{pid}: stand_in should say what the part stands in for")
        if kind == "opamp" and str(p.get("model")) not in library["opamp"]:
            raise CircuitError(f"{pid}: no op amp model {p.get('model')!r} in models.yaml")
        if kind == "transistor" and str(p.get("model")) not in library["transistor"]:
            raise CircuitError(f"{pid}: no transistor model {p.get('model')!r} in models.yaml; "
                               f"use one of {', '.join(library['transistor'])}")
        if kind in TUBES and str(p.get("model")) not in library[kind]:
            raise CircuitError(f"{pid}: no {kind} model {p.get('model')!r} in models.yaml; "
                               f"use one of {', '.join(library[kind])}")
        if kind == "diode" and str(p.get("model")) not in library["diode"]:
            raise CircuitError(f"{pid}: no diode model {p.get('model')!r} in models.yaml; "
                               f"use one of {', '.join(library['diode'])}")
        for n in nodes:
            if not re.fullmatch(r"[a-z][a-z0-9_]*", str(n)):
                raise CircuitError(f"{pid}: pin name {n!r} should be lowercase letters, digits and _")
            seen.setdefault(n, []).append(pid)
    if GROUND not in seen:
        raise CircuitError("nothing connects to gnd")
    loose = {n: who for n, who in seen.items() if len(who) < 2}
    if loose:
        raise CircuitError("these points only touch one part, so nothing flows through them: "
                           + ", ".join(f"{n} ({who[0]})" for n, who in loose.items()))
    inputs, mains = (sum(p["kind"] == k for p in parts.values()) for k in ("input", "mains"))
    if inputs > 1 or (inputs == 0 and not mains):
        raise CircuitError("the circuit needs exactly one input (or none, if it runs from the wall)")
    if doc.get("output") not in seen:
        raise CircuitError("output must name a point in the circuit")
    if doc.get("oversample") not in (None, 2, 3, 4, 8):
        raise CircuitError("oversample: steps per sample must be 2, 3, 4 or 8")
    if doc.get("free_running") not in (None, True) or (doc.get("free_running") and not mains):  # an oscillator of its own (see later() in site/circuit.js)
        raise CircuitError("free_running: true is for an amp run from the wall with an oscillator in it; leave it out otherwise")
    for n in doc.get("split", []):  # where the browser may solve the circuit in blocks (see blocks() in site/circuit.js)
        if n not in seen or n == GROUND or n == doc["output"]:
            raise CircuitError(f"split: {n!r} must be a point in the circuit other than gnd and the output")
    return doc


def settings(doc, changes=None):
    """Part values and knob positions, with any changes applied. {"R7": 1000.0, "TONE": 0.5, ...}
    A knob's track is "<knob>.track"."""
    out = {}
    for pid, p in doc["parts"].items():
        if p["kind"] == "pot":
            out[pid] = float(p.get("position", 0.5))
            out[pid + ".track"] = number(p["value"])
        elif p["kind"] == "input":
            out[pid] = 1.0  # how hard the input pushes: the signal is multiplied by this
        elif "value" in p:
            out[pid] = number(p["value"])
        if p["kind"] in ("transistor", "diode") + TUBES:
            out[pid + ".model"] = str(p["model"])  # which model it uses: settings can swap it
        if p["kind"] == "mains":
            out[pid + ".off"] = float("inf")  # seconds until it's switched off
    for pid, v in (changes or {}).items():
        if pid not in out:
            raise CircuitError(f"there is no part called {pid}")
        out[pid] = str(v) if pid.endswith(".model") else number(v)
    return out


def taper(kind, position):
    """How much of the track sits between the first pin and the wiper. Audio tracks (used for volume)
    change slowly at first: about 10% of the track at half way. Reverse audio is the mirror image:
    fast at first, about 90% at half way. Must match taper() in site/circuit.js."""
    if kind == "audio":
        return (10 ** (2 * position) - 1) / 99
    if kind == "reverse":
        return 1 - taper("audio", 1 - position)
    return position


def pot_halves(total, position, kind="linear"):
    """A pot is two resistors in a row that always add up to the track: one end to the wiper, wiper to the other end."""
    share = taper(kind, position)
    return max(total * share, SMALLEST_OHMS), max(total * (1 - share), SMALLEST_OHMS)


def netlist(doc, changes=None, source="", title=None):
    """The circuit as ngspice text. `source` replaces the input with a real signal source."""
    v = settings(doc, changes)
    library = models()
    lib = library["opamp"]
    node = lambda n: "0" if n == GROUND else n
    lines = [f"* {title or doc.get('title', 'circuit')} (generated from circuit.yaml)"]
    used, diodes, transistors, fed = set(), set(), set(), {}
    for pid, p in doc["parts"].items():
        k, pins = p["kind"], p["pins"]
        if k == "resistor":
            lines.append(f"R{pid} {node(pins[0])} {node(pins[1])} {v[pid]:.9g}")
        elif k == "capacitor":
            lines.append(f"C{pid} {node(pins[0])} {node(pins[1])} {v[pid]:.9g}")
        elif k == "inductor":
            lines.append(f"L{pid} {node(pins[0])} {node(pins[1])} {v[pid]:.9g}")
        elif k in ("battery", "source"):
            lines.append(f"V{pid} {node(pins[0])} {node(pins[1])} DC {v[pid]:.9g}")
        elif k == "mains":
            amp, freq, off = v[pid] * 2 ** .5, float(p.get("freq", 60)), v[pid + ".off"]
            if off == float("inf"):
                lines.append(f"V{pid} {node(pins[0])} {node(pins[1])} DC 0 SIN(0 {amp:.9g} {freq:.9g})")
            else:  # switched off part way: the wall's sine until then, nothing after
                lines.append(f"B{pid} {node(pins[0])} {node(pins[1])} V=(time<{off:.9g})*{amp:.9g}*sin({2 * 3.141592653589793 * freq:.9g}*time)")
        elif k == "transformer":
            lines += transformer_lines(pid, p, node)
        elif k == "input":
            lines.append(source.replace("IN+", node(pins[0])).replace("IN-", node(pins[1]))
                         if source else f"V{pid} {node(pins[0])} {node(pins[1])} DC 0 AC 1")
        elif k == "pot":
            one, two = pot_halves(v[pid + ".track"], v[pid], p.get("taper", "linear"))
            if pins[0] != pins[1]:  # a pot with its wiper tied to one end is a single variable resistor
                lines.append(f"R{pid}_1 {node(pins[0])} {node(pins[1])} {one:.9g}")
            if pins[1] != pins[2]:
                lines.append(f"R{pid}_2 {node(pins[1])} {node(pins[2])} {two:.9g}")
        elif k == "transistor":
            m = v[pid + ".model"]
            if m not in library["transistor"]:
                raise CircuitError(f"{pid}: no transistor model {m!r} in models.yaml")
            transistors.add(m)
            lines.append(f"Q{pid} {node(pins['collector'])} {node(pins['base'])} {node(pins['emitter'])} {transistor_name(m)}")
        elif k == "diode":
            m = v[pid + ".model"]
            diodes.add(m)
            lines.append(f"D{pid} {node(pins[0])} {node(pins[1])} {diode_name(m)}")
        elif k in TUBES:
            lines += tube_lines(pid, k, pins, v[pid + ".model"])
            if k != "rectifier":
                diodes.add("tube-grid")
        elif k == "opamp":
            m = str(p["model"])
            used.add(m)
            lines.append(f"X{pid} {node(pins['plus'])} {node(pins['minus'])} {node(pins['power'])} {node(pins['out'])} OPAMP_{m}")
            on = (m, pins["power"])  # op amps of one type on one supply share chips, and each chip's current is drawn once
            fed[on] = fed.get(on, 0) + 1
            if (fed[on] - 1) % int(lib[m]["per_chip"]) == 0:
                vcc = node(pins["power"])
                lines.append(f"B{pid}q {vcc} 0 I = {float(lib[m]['supply_a']):.9g}*tanh(V({vcc})/{SUPPLY_KNEE})")
    for m in sorted(diodes):
        lines.append(".model DTUBEGRID D(IS=1e-9 N=1)" if m == "tube-grid" else diode_model(m, library["diode"][m]))
    for m in sorted(transistors):
        lines.append(transistor_model(m, library["transistor"][m]))
    for m in sorted(used):
        lines += opamp_subckt(m, lib[m])
    return "\n".join(lines) + "\n"


def transformer(name):
    """A transformer's model as the browser's solver takes it: numbers only."""
    m = models()["transformer"][str(name)]
    return {"name": str(name), "henries": float(m["henries"]), "coupling": float(m["coupling"]),
            "windings": {w: {"turns": float(x["turns"]), "ohms": float(x["ohms"])} for w, x in m["windings"].items()}}


def transformer_lines(pid, p, node):
    """Each winding a resistor and a coil, every pair of coils coupled: K = coupling. The same as site/circuit.js."""
    m = transformer(p["model"])
    used, lines, coils = p.get("windings", list(m["windings"])), [], []
    for n, name in enumerate(used):
        w, a, b, inner = m["windings"][name], node(p["pins"][2 * n]), node(p["pins"][2 * n + 1]), f"{pid}_{n}"
        lines += [f"R{pid}w{n} {a} {inner} {max(w['ohms'], 1e-3):.9g}", f"R{pid}leak{n} {inner} 0 {LEAK:.9g}",
                  f"L{pid}_{n} {inner} {b} {m['henries'] * w['turns'] ** 2:.9g}"]
        coils.append(f"L{pid}_{n}")
    lines += [f"K{pid}_{x}_{y} {coils[x]} {coils[y]} {m['coupling']:.9g}" for x in range(len(coils)) for y in range(x + 1, len(coils))]
    return lines


def transistor_name(model):
    return "Q_" + re.sub(r"\W", "_", model)


def transistor_model(name, m):
    """Ebers-Moll in ngspice's Gummel-Poon model: everything it adds beyond these is left off."""
    kind = "PNP" if m.get("type") == "pnp" else "NPN"
    keys = {"is": "Is", "bf": "Bf", "br": "Br", "rb": "Rb", "cje": "Cje", "cjc": "Cjc", "nf": "Nf", "nr": "Nr"}
    # Mje=0 and Mjc=0 hold the junction capacitances fixed, as the browser does. In a circuit with
    # thousands of times gain, letting them vary with voltage is enough to move the frequency curve.
    return (f".model {transistor_name(name)} {kind}(" + " ".join(f"{spice}={float(m[k]):.6g}" for k, spice in keys.items() if k in m)
            + " Mje=0 Mjc=0)")


def diode_name(model):
    return "D_" + re.sub(r"\W", "_", model)


def diode_model(name, m):
    extra = "".join(f" {key}={m[key]:.6g}" for key, spice in (("m", "M"), ("tt", "tt")) if key in m)
    extra = extra.replace(" m=", " M=")
    return (f".model {diode_name(name)} D(Is={m['is']:.6g} N={m['n']:.6g} Rs={m['rs']:.6g} "
            f"Cjo={m['cjo']:.6g}{extra})")


def tube(kind, name):
    """A tube's model as the browser's solver takes it: numbers only, plus its name."""
    m = models()[kind][str(name)]
    return {"name": str(name), **{k: float(v) for k, v in m.items() if k != "about"}}


def softplus(z):
    """ln(1 + e^z) for ngspice, written so it never overflows (as site/circuit.js does)."""
    return f"(uramp({z})+ln(1+exp(-abs({z}))))"


def tube_lines(pid, kind, pins, name):
    """A tube for ngspice: Koren's equations as behavioral current sources, the grid-current
    diode, and the capacitances between the electrodes. The same as site/circuit.js solves."""
    t, node = tube(kind, name), lambda n: "0" if n == GROUND else n
    if kind == "rectifier":  # a vacuum diode from each plate to the cathode: I = k V^ex, none the other way
        k = node(pins["cathode"])
        return [f"B{pid}a{n} {node(pins[plate])} {k} I={t['k']:.9g}*pow(uramp(v({node(pins[plate])},{k})),{t['ex']:.9g})"
                for n, plate in enumerate(("plate1", "plate2"))]
    p, g, k = node(pins["plate"]), node(pins["grid"]), node(pins["cathode"])
    vg, vp = f"v({g},{k})", f"v({p},{k})"
    lines = []
    if kind == "triode":
        z = f"({t['kp']:.9g}*(1/{t['mu']:.9g}+{vg}/sqrt({t['kvb']:.9g}+{vp}*{vp})))"
        e1 = f"({vp}/{t['kp']:.9g}*{softplus(z)})"
        lines.append(f"B{pid}p {p} {k} I=2*pow(uramp({e1}),{t['ex']:.9g})/{t['kg1']:.9g}")
        caps = [("cg", g, k, t["ccg"]), ("gp", g, p, t["cgp"]), ("cp", k, p, t["ccp"])]
    else:
        s = node(pins["screen"])
        vs = f"v({s},{k})"
        z = f"({t['kp']:.9g}*(1/{t['mu']:.9g}+{vg}/max({vs},1e-9)))"
        e1 = f"(max({vs},1e-9)/{t['kp']:.9g}*{softplus(z)})"
        lines.append(f"B{pid}p {p} {k} I=({vs}>0)*2*pow(uramp({e1}),{t['ex']:.9g})/{t['kg1']:.9g}*atan({vp}/{t['kvb']:.9g})")
        lines.append(f"B{pid}s {s} {k} I=pow(uramp({vs}/{t['mu']:.9g}+{vg}),{t['ex']:.9g})/{t['kg2']:.9g}")
        caps = [("cg", g, k, t["ccg"]), ("gp", g, p, t["cpg"]), ("cp", k, p, t["ccp"])]
    lines.append(f"R{pid}gi {g} {pid}_gi {t['rgi'] + 1:.9g}")
    lines.append(f"D{pid}g {pid}_gi {k} DTUBEGRID")
    lines += [f"C{pid}{tag} {a} {b} {c:.9g}" for tag, a, b, c in caps if c > 0]
    return lines


def opamp_parts(model):
    """The op amp model as plain numbers: an input resistor, a current set by the input
    difference, one slow internal pole, an output buffer, and the steady current its chip runs on. Shared with the browser."""
    gain = 10 ** (model["gain_db"] / 20)
    cc = 30e-12
    gm = 2 * 3.141592653589793 * model["bandwidth_hz"] * cc
    return {"rin": float(model["input_ohms"]), "gm": gm, "rp": gain / gm, "cc": cc,
            "ro": float(model["output_ohms"]), "headroom": float(model["headroom_v"]),
            "imax": float(model["slew_v_per_us"]) * 1e6 * cc, "supply_a": float(model["supply_a"]),
            "per_chip": int(model["per_chip"])}


def opamp_model(name, model):
    """What the browser gets for an op amp: the solver's numbers, plus the datasheet figures lessons quote
    (U1.bandwidth_hz). Lessons and the editor share it."""
    return {"name": str(name), **{k: float(model[k]) for k in ("gain_db", "bandwidth_hz", "slew_v_per_us")}, **opamp_parts(model)}


def opamp_subckt(name, model):
    """The same model in ngspice, and the same as OPAMP4558 in parts.lib: a speed limit on the
    input stage, and diodes that stop the output short of each supply rail. The current the chip runs on is netlist()'s
    to add, once for each chip."""
    o = opamp_parts(model)
    return [f".subckt OPAMP_{name} inp inn vcc out",
            f"Rin inp inn {o['rin']:.9g}",
            f"B1 0 x I = {o['imax']:.9g}*tanh({o['gm']:.9g}*(V(inp)-V(inn))/{o['imax']:.9g})",
            f"Rp x 0 {o['rp']:.9g}",
            f"Cc x 0 {o['cc']:.9g}",
            f"Vh vcc hi {o['headroom']:.9g}",
            f"Vl lo 0 {o['headroom']:.9g}",
            "Dh x hi D_RAIL",
            "Dl lo x D_RAIL",
            "Eo o1 0 x 0 1",
            f"Ro o1 out {o['ro']:.9g}",
            ".ends",
            ".model D_RAIL D(Is=1e-12 N=0.5 Rs=1)"]


def for_browser(doc):
    """Everything the site needs, with values as plain numbers and models filled in."""
    library = models()
    lib = library["opamp"]
    diodes = {name: {k: (float(v) if not isinstance(v, str) else v) for k, v in m.items()} for name, m in library["diode"].items()}
    parts = {}
    for pid, p in doc["parts"].items():
        q = {k: p[k] for k in ("kind", "pins", "name", "why", "knob", "group", "taper", "stand_in", "part", "type") if k in p}
        if "value" in p:
            q["value"] = number(p["value"])
        if p["kind"] == "pot":
            q["position"] = float(p.get("position", 0.5))
        if p["kind"] == "opamp":
            q["model"] = opamp_model(p["model"], lib[str(p["model"])])
        if p["kind"] == "diode":
            q["model"] = {"name": str(p["model"]), **diodes[str(p["model"])]}
        if p["kind"] == "transistor":
            m = library["transistor"][str(p["model"])]
            q["model"] = {"name": str(p["model"]), **{k: (v if isinstance(v, str) else float(v)) for k, v in m.items()}}
        if p["kind"] in TUBES:
            q["model"] = tube(p["kind"], p["model"])
        if p["kind"] == "transformer":
            q["model"] = transformer(p["model"])
            q["windings"] = p.get("windings", list(q["model"]["windings"]))
        if p["kind"] == "mains":
            q["freq"] = float(p.get("freq", 60))
        from engine.catalog import pinout  # imported here: the catalog builds on this module
        where = pinout(p)
        if where:
            q["pinout"] = where
        parts[pid] = q
    transistors = {name: {"name": name, **{k: (v if isinstance(v, str) else float(v)) for k, v in m.items()}}
                   for name, m in library["transistor"].items()}
    out = {"title": doc.get("title", ""), "about": doc.get("about", ""), "output": doc["output"], "parts": parts,
           "diodes": {name: {"name": name, **m} for name, m in diodes.items()}, "transistors": transistors}
    if doc.get("split"):
        out["split"] = list(doc["split"])
    if doc.get("oversample"):
        out["oversample"] = int(doc["oversample"])
    if doc.get("free_running"):
        out["free_running"] = True
    kinds = {p["kind"] for p in doc["parts"].values()} & set(TUBES)
    if kinds:  # every tube of each kind used, so a lesson can swap one for another
        out["tubes"] = {k: {name: tube(k, name) for name in library[k]} for k in sorted(kinds)}
    return out


if __name__ == "__main__":
    import sys
    print(json.dumps(for_browser(load(sys.argv[1])), indent=1))
