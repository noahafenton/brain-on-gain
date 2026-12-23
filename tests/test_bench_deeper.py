"""'Dig deeper' on the multimeter lesson and the repair benches (`deeper:` in meter.yaml and repair.yaml).

Every figure a section checks must match the simulated circuit wherever the knobs are, its text must fill in
with no number missing, and a mistake in the file must be refused. tests/test_practice.py and
tests/test_repair.py check, in a browser, that a section stays out of sight until its task is done or its fault
is fixed."""
import copy
import json
import subprocess

import pytest

from engine import circuit, practice, repair
from engine.circuit import CircuitError
from engine.sim import ROOT

BENCHES = [(practice, name) for name in practice.names()] + [(repair, name) for name in repair.names()]
IDS = [f"{kind.__name__.split('.')[-1]}-{name}" for kind, name in BENCHES]


def filled(kind, name, turned=None):
    """Every section, filled in as the page does it, with every knob turned to one place (or left where it starts)."""
    doc = circuit.for_browser(circuit.load(name))
    knobs = {} if turned is None else {pid: turned for pid, p in doc["parts"].items() if p["kind"] == "pot"}
    data = {**kind.for_browser(name), "circuit": doc, "knobs": knobs}
    done = subprocess.run(["node", "tests/lesson.js"], input=json.dumps(data), text=True, capture_output=True, check=True, cwd=ROOT)
    return json.loads(done.stdout)


@pytest.mark.parametrize("turned", [None, 0, 1], ids=["as-it-starts", "all-down", "all-up"])
@pytest.mark.parametrize("kind,name", BENCHES, ids=IDS)
def test_every_figure_agrees_with_the_simulator(kind, name, turned):
    items = filled(kind, name, turned)
    assert any(item["text"] for item in items), "this bench has no Dig deeper sections"
    for item in items:
        assert "error" not in item, f"{item['id']}: {item.get('error')}"
        for title, text in item["text"].items():
            for bad in ("{", "NaN", "Infinity", "undefined"):
                assert bad not in title + text, f"{item['id']}, {title}"
        for c in item["checks"]:
            miss = abs(c["claim"] - c["sim"]) / abs(c["sim"])
            print(f"{name}/{item['id']}/{c['title']}: textbook {c['claim']:.4g}, simulated {c['sim']:.4g} ({miss:.1%})")
            assert miss < c["agree"], f"{item['id']}, {c['title']}: textbook {c['claim']:.4g} vs simulated {c['sim']:.4g}"


def refused(kind, change):
    data, doc = kind.load("clean-boost")
    data = copy.deepcopy(data)
    change(data)
    with pytest.raises(CircuitError) as e:
        kind.check(data, doc)
    return str(e.value)


@pytest.mark.parametrize("kind,items", [(practice, "tasks"), (repair, "faults")], ids=["practice", "repair"])
def test_a_mistake_in_a_section_is_refused(kind, items):
    def section(**change):
        return lambda d: d[items][0]["deeper"][0].update(change)
    assert "isn't under the file's sources" in refused(kind, section(sources=["nowhere"]))
    assert "say where it comes from" in refused(kind, section(sources=[]))
    assert "needs a title and text" in refused(kind, section(text=""))
    assert "one cell per heading" in refused(kind, section(table={"head": ["a", "b"], "rows": [["1"]]}))
    assert "a check needs sim" in refused(kind, section(checks=[{"claim": "1"}]))
    assert "isn't in the circuit" in refused(kind, section(checks=[{"claim": "1", "sim": "1", "set": {"R99": 1}}]))
    assert "never cited: spare" in refused(kind, lambda d: d["sources"].update(spare="A book"))
    # a section on the bench itself would be on show before the fault is found
    assert "deeper" in refused(kind, lambda d: d.update(deeper=d[items][0]["deeper"]))
