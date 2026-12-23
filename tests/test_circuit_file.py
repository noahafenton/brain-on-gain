"""circuit.yaml is the one description of a circuit. These check that it means what it says:
it matches the pedal it was taken from, ngspice and the browser agree on it, and mistakes
in it are caught with a clear message."""
import copy
import json
import subprocess

import numpy as np
import pytest
from scipy.signal import resample_poly

from engine import circuit, lesson
from engine.render import OVER, RATE, dry, render
from engine.sim import CIRCUITS, ROOT, WORK, run_text

TONE = circuit.load("ts-tone")
POSITIONS = (0, .1, .25, .5, .75, .9, 1)
FREQS = np.geomspace(30, 16000, 50)


def browser(job):
    done = subprocess.run(["node", str(ROOT / "tests" / "circuit.js")], input=json.dumps(job),
                          text=True, capture_output=True, check=True)
    return json.loads(done.stdout)


def spice_curve(text, tag):
    f, v = run_text(text, tag, "ac dec 20 30 16k", ["v(out)"])
    return np.interp(FREQS, f.real, abs(v))


def db(x):
    return 20 * np.log10(np.asarray(x))


@pytest.mark.parametrize("position", POSITIONS)
def test_file_matches_the_original_pedal(position):
    """The tone section exactly as it appears in tube-screamer/stage.cir, which the site already uses."""
    turn = 1 - position  # stage.cir measures the knob from the other end
    original = f"""* tone section copied from tube-screamer/stage.cir
.include {CIRCUITS / 'parts.lib'}
Vcc vcc 0 9
Vref vref 0 4.5
Vin o1 vref DC 0 AC 1
R7  o1 p2 1k
C5  p2 0 220n
R8  p2 vref 10k
Rt1 p2 w {{20k*(1-{turn})+1}}
Rt2 w n2 {{20k*{turn}+1}}
R9  w w2 220
C6  w2 0 220n
X2  p2 n2 vcc o2 OPAMP4558
R11 o2 n2 1k
C7  o2 out 1u
Rv  out 0 100k
"""
    want = spice_curve(original, f"tone_original_{position}")
    got = spice_curve(circuit.netlist(TONE, {"TONE": position}), f"tone_file_{position}")
    assert np.max(abs(db(got) - db(want))) < .05


@pytest.mark.parametrize("position", POSITIONS)
def test_browser_curve_matches_ngspice(position):
    want = spice_curve(circuit.netlist(TONE, {"TONE": position}), f"tone_curve_{position}")
    got = browser({"doc": circuit.for_browser(TONE), "settings": {"TONE": position}, "freqs": list(FREQS)})["gain"]
    assert np.max(abs(db(got) - db(want))) < .05


DESIGNS = {  # changes the Design step allows
    "small_track": {"TONE": .3, "TONE.track": 2000},
    "big_drain": {"TONE": .9, "R9": 2200, "C6": 47e-9},
    "everything": {"TONE": .7, "TONE.track": 50e3, "R7": 4700, "C5": 47e-9, "R9": 100, "C6": 1e-6, "R11": 10e3},
}


@pytest.mark.parametrize("name", DESIGNS)
def test_browser_curve_matches_ngspice_for_new_designs(name):
    want = spice_curve(circuit.netlist(TONE, DESIGNS[name]), f"tone_design_{name}")
    got = browser({"doc": circuit.for_browser(TONE), "settings": DESIGNS[name], "freqs": list(FREQS)})["gain"]
    assert np.max(abs(db(got) - db(want))) < .05


@pytest.mark.parametrize("position", (0, .5, 1))
def test_browser_sound_matches_ngspice(position):
    """Play the distorted riff through the tone control in both, and compare the waves."""
    clip, _ = render("tube-screamer", {"id": "tone_test"}, "lead", .6)
    WORK.mkdir(exist_ok=True)
    table = WORK / f"tone_input_{position}.txt"
    up = resample_poly(clip, OVER, 1)
    step = 1 / (RATE * OVER)
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(TONE, {"TONE": position}, source), f"tone_sound_{position}",
                    f"tran {step:.9g} {len(clip) / RATE:.9g} 0 {step:.9g}", ["v(out)"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    mine = browser({"doc": circuit.for_browser(TONE), "settings": {"TONE": position}, "input": list(map(float, clip))})
    skip = int(.05 * RATE)
    got, want = np.array(mine["out"])[skip:], want[skip:len(mine["out"])]
    error = np.std(got - want) / np.std(want)
    print(position, f"{error:.3%}")
    assert error < .01
    assert mine["withinRails"]


def broken(change):
    doc = copy.deepcopy(TONE)
    change(doc["parts"])
    with pytest.raises(circuit.CircuitError) as caught:
        circuit.check(doc)
    return str(caught.value)


def test_mistakes_are_caught_clearly():
    assert "only touch one part" in broken(lambda p: p["R9"].update(pins=["w", "nowhere"]))
    assert "unknown kind" in broken(lambda p: p["R7"].update(kind="resistr"))
    assert "between 0 and 1" in broken(lambda p: p["TONE"].update(position=1.5))
    assert "needs a value" in broken(lambda p: p["C5"].pop("value"))
    assert "pins named" in broken(lambda p: p["U2"].update(pins={"plus": "a", "minus": "b", "out": "o"}))
    assert "no op amp model" in broken(lambda p: p["U2"].update(model="741"))
    with pytest.raises(circuit.CircuitError, match="no part called"):
        circuit.settings(TONE, {"R99": "1k"})


def test_values_read_like_a_parts_list():
    assert circuit.number("4.7k") == 4700
    assert circuit.number("220n") == pytest.approx(220e-9)
    assert circuit.number("1M") == 1e6
    assert circuit.number(9) == 9
    with pytest.raises(circuit.CircuitError):
        circuit.number("lots")


def test_every_part_explains_itself():
    for path in CIRCUITS.glob("*/circuit.yaml"):
        doc = circuit.load(path.parent.name)
        for pid, p in doc["parts"].items():
            assert p.get("name") and p.get("why"), f"{path.parent.name}/{pid} needs a name and a why"


TS = circuit.load("tube-screamer")


def spice_sound(doc, changes, x, tag):
    """Play x through a circuit file in ngspice. Returns (clipping stage, output)."""
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / f"{tag}.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, o1, out = run_text(circuit.netlist(doc, changes, source), tag, f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}",
                          ["v(o1)", "v(out)"])
    grid = np.arange(len(up)) * step
    return [resample_poly(np.interp(grid, t, v), 1, OVER) for v in (o1 - 4.5, out)]


@pytest.mark.parametrize("name,mine,original,model", [
    ("stock", {}, {}, None),
    ("leds", {}, {}, "red-led"),
    ("full_drive_bright", {"DRIVE": 1, "TONE": 1}, {"DRIVE": "500k", "TONE": "0"}, None),
])
def test_pedal_file_sounds_like_the_original(name, mine, original, model):
    """circuits/tube-screamer/circuit.yaml in ngspice against the original stage.cir in ngspice."""
    doc = copy.deepcopy(TS)
    if model:
        for d in ("D1", "D2"):
            doc["parts"][d]["model"] = model
    diodes = {"red-led": "CLIP_LED"}.get(model, "CLIP_SI")
    want = render("tube-screamer", {"id": f"original_{name}", "params": original, "diodes": diodes}, "lead", .4)
    got = spice_sound(doc, mine, dry("lead")[: int(.4 * RATE)], f"pedal_file_{name}")
    skip = int(.05 * RATE)
    for w, g in zip(want, got):
        assert np.std(g[skip:] - w[skip:]) / np.std(w[skip:]) < .002


def test_tone_section_is_the_same_in_both_files():
    """The tone lesson and the overdrive share these parts. They must not drift apart."""
    tone = TONE["parts"]
    for pid in ("R7", "C5", "R8", "TONE", "R9", "C6", "U2", "R11", "C7", "RV"):
        a, b = tone[pid], TS["parts"][pid]
        for key in ("kind", "value", "model", "position", "name", "why"):
            assert a.get(key) == b.get(key), f"{pid} {key} differs between ts-tone and tube-screamer"


GUITAR = circuit.load("guitar-knobs")
GUITAR_SETTINGS = {  # coils, audio-taper knobs, and the cable together
    "full_up": {"VOL": 1, "TONE": 1},
    "volume_7": {"VOL": .7, "TONE": 1},
    "tone_0": {"VOL": 1, "TONE": 0},
    "both_half": {"VOL": .5, "TONE": .5, "CABLE": 1e-9},
}


@pytest.mark.parametrize("name", GUITAR_SETTINGS)
def test_guitar_curve_matches_ngspice(name):
    settings = GUITAR_SETTINGS[name]
    f, v = run_text(circuit.netlist(GUITAR, settings), f"guitar_{name}", "ac dec 20 30 16k", ["v(jack)"])
    want = abs(v)  # compared at ngspice's own frequencies: there's a resonant peak to land on exactly
    got = browser({"doc": circuit.for_browser(GUITAR), "settings": settings, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(want))) < .05


@pytest.mark.parametrize("name", ("full_up", "tone_0"))
def test_guitar_sound_matches_ngspice(name):
    x = dry("lead")[: int(.5 * RATE)]
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / f"guitar_input_{name}.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(GUITAR, GUITAR_SETTINGS[name], source), f"guitar_sound_{name}",
                    f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}", ["v(jack)"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    got = np.array(browser({"doc": circuit.for_browser(GUITAR), "settings": GUITAR_SETTINGS[name], "input": list(map(float, x))})["out"])
    skip = int(.05 * RATE)
    error = np.std(got[skip:] - want[skip:len(got)]) / np.std(want[skip:])
    print(name, f"{error:.3%}")
    assert error < .01


def test_audio_taper_is_about_ten_percent_at_half_way():
    assert circuit.taper("audio", .5) == pytest.approx(.0909, abs=1e-3)
    assert circuit.taper("audio", 0) == 0 and circuit.taper("audio", 1) == 1
    assert circuit.taper("linear", .3) == .3


def test_reverse_taper_is_the_mirror_image():
    assert circuit.taper("reverse", .5) == pytest.approx(1 - .0909, abs=1e-3)
    assert circuit.taper("reverse", 0) == 0 and circuit.taper("reverse", 1) == 1


def test_tapers_match_the_browser():
    script = ("const C=require('./site/circuit.js');"
              "console.log(JSON.stringify(['linear','audio','reverse'].map(k=>[0,.1,.33,.5,.77,1].map(p=>C.taper(k,p)))))")
    got = json.loads(subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True, cwd=ROOT).stdout)
    want = [[circuit.taper(k, p) for p in (0, .1, .33, .5, .77, 1)] for k in ("linear", "audio", "reverse")]
    assert np.allclose(got, want, rtol=0, atol=1e-12)


def test_reverse_taper_curve_matches_ngspice():
    doc = circuit.load("tone-knob")
    doc["parts"]["TONE"]["taper"] = "reverse"
    f, v = run_text(circuit.netlist(doc, {"TONE": .3}), "reverse_taper", "ac dec 20 20 16k", ["v(a)"])
    got = browser({"doc": circuit.for_browser(doc), "settings": {"TONE": .3}, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(abs(v)))) < .05


BOOST = circuit.load("clean-boost")


def test_transistor_rests_where_ngspice_says():
    """The DC operating point: where the transistor sits with no signal."""
    text = circuit.netlist(BOOST) + ".control\nop\nprint v(b) v(c) v(e)\n.endc\n.end\n"
    WORK.mkdir(exist_ok=True)
    (WORK / "boost_op.cir").write_text(text)
    out = subprocess.run(["ngspice", "-b", str(WORK / "boost_op.cir")], capture_output=True, text=True).stdout
    want = {n: float(next(l for l in out.splitlines() if l.strip().startswith(f"v({n})")).split("=")[1]) for n in "bce"}
    got = json.loads(subprocess.run(["node", "-e", "const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>process.stdout.write(JSON.stringify(C.operating(JSON.parse(t),{}))))"],
                                    input=json.dumps(circuit.for_browser(BOOST)), text=True, capture_output=True, check=True, cwd=ROOT).stdout)
    for n in "bce":
        assert got[n] == pytest.approx(want[n], abs=2e-3), n


def test_the_boost_control_leaves_the_collector_room():
    """The emitter resistor sets the bias as well as the gain: too small, and the transistor sits fully on (#60)."""
    lowest = circuit.number(lesson.load("clean-boost")[0]["controls"]["RE"]["min"])
    rest = json.loads(subprocess.run(["node", "-e", "const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);process.stdout.write(JSON.stringify(C.operating(j.doc,j.settings)))})"],
                                     input=json.dumps({"doc": circuit.for_browser(BOOST), "settings": {"RE": lowest}}), text=True, capture_output=True, check=True, cwd=ROOT).stdout)
    assert rest["c"] - rest["e"] > 2, rest


@pytest.mark.parametrize("settings", [{}, {"RE": 100, "RC": 22e3}, {"R1": 220e3}])
def test_transistor_curve_matches_ngspice(settings):
    f, v = run_text(circuit.netlist(BOOST, settings), f"boost_{len(settings)}_{settings.get('R1', 0)}", "ac dec 20 20 16k", ["v(out)"])
    got = browser({"doc": circuit.for_browser(BOOST), "settings": settings, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(abs(v)))) < .05


@pytest.mark.parametrize("level", (0.5, 3))  # clean, and hard enough to clip at the transistor's limits
def test_transistor_sound_matches_ngspice(level):
    x = dry("lead")[: int(.5 * RATE)] * level
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / f"boost_input_{level}.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(BOOST, {}, source), f"boost_sound_{level}", f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}", ["v(out)"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    got = np.array(browser({"doc": circuit.for_browser(BOOST), "settings": {}, "input": list(map(float, x))})["out"])
    skip = int(.05 * RATE)
    error = np.std(got[skip:] - want[skip:len(got)]) / np.std(want[skip:])
    print(level, f"peak {abs(want).max():.2f} V, error {error:.3%}")
    assert error < .02


FUZZ = circuit.load("fuzz")
SILICON = {"Q1.model": "silicon-npn", "Q2.model": "silicon-npn"}


def operating_point(doc, settings):
    text = circuit.netlist(doc, settings) + ".control\nop\nprint v(b1) v(c1) v(e2) v(c2)\n.endc\n.end\n"
    WORK.mkdir(exist_ok=True)
    (WORK / "fuzz_op.cir").write_text(text)
    out = subprocess.run(["ngspice", "-b", str(WORK / "fuzz_op.cir")], capture_output=True, text=True).stdout
    return {n: float(next(l for l in out.splitlines() if l.strip().startswith(f"v({n})")).split("=")[1]) for n in ("b1", "c1", "e2", "c2")}


@pytest.mark.parametrize("settings", [{}, SILICON])
def test_fuzz_rests_where_ngspice_says(settings):
    want = operating_point(FUZZ, settings)
    script = "const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);process.stdout.write(JSON.stringify(C.operating(j.doc,j.settings)))})"
    got = json.loads(subprocess.run(["node", "-e", script], input=json.dumps({"doc": circuit.for_browser(FUZZ), "settings": settings}),
                                    text=True, capture_output=True, check=True, cwd=ROOT).stdout)
    for n, v in want.items():
        assert got[n] == pytest.approx(v, abs=3e-3), n


@pytest.mark.parametrize("settings", [{}, SILICON, {"FUZZ": 0.3, "GVOL": 0.6}])
def test_fuzz_curve_matches_ngspice(settings):
    f, v = run_text(circuit.netlist(FUZZ, settings), f"fuzz_ac_{len(settings)}", "ac dec 20 20 16k", ["v(out)"])
    got = browser({"doc": circuit.for_browser(FUZZ), "settings": settings, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(abs(v)))) < .05


@pytest.mark.parametrize("name,settings", [("germanium", {}), ("silicon", SILICON), ("cleaned_up", {"GVOL": 0.5})])
def test_fuzz_sound_matches_ngspice(name, settings):
    x = dry("lead")[: int(.4 * RATE)]
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / f"fuzz_input_{name}.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(FUZZ, settings, source), f"fuzz_sound_{name}", f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}", ["v(out)"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    got = np.array(browser({"doc": circuit.for_browser(FUZZ), "settings": settings, "input": list(map(float, x))})["out"])
    skip = int(.05 * RATE)
    error = np.std(got[skip:] - want[skip:len(got)]) / np.std(want[skip:])
    print(name, f"peak {abs(want).max():.2f} V, error {error:.3%}")
    assert error < .03


BUFFERS = circuit.load("buffers")
BUFFERED = {"RBY": 1e9, "RSI": 1, "RSO": 1}


@pytest.mark.parametrize("settings", [{}, {"LOAD": 10e3, "CABLE2": 2e-9}, BUFFERED, {**BUFFERED, "LOAD": 10e3, "CABLE2": 2e-9}])
def test_buffer_curve_matches_ngspice(settings):
    """Switches of 1 ohm and 1 GΩ next to a transistor: both ways round, light and heavy loads."""
    f, v = run_text(circuit.netlist(BUFFERS, settings), f"buffers_ac_{len(settings)}_{settings.get('LOAD', 0)}", "ac dec 20 20 16k", ["v(far)"])
    got = browser({"doc": circuit.for_browser(BUFFERS), "settings": settings, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(abs(v)))) < .05


def test_buffer_sound_matches_ngspice():
    settings = {**BUFFERED, "LOAD": 10e3}
    x = dry("lead")[: int(.4 * RATE)] * .3
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / "buffers_input.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(BUFFERS, settings, source), "buffers_sound", f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}", ["v(far)"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    got = np.array(browser({"doc": circuit.for_browser(BUFFERS), "settings": settings, "input": list(map(float, x))})["out"])
    skip = int(.05 * RATE)
    error = np.std(got[skip:] - want[skip:len(got)]) / np.std(want[skip:])
    print(f"peak {abs(want).max():.2f} V, error {error:.3%}")
    assert error < .02


HARMONICS = circuit.load("harmonics")


def spectrum_in_browser(doc, settings, tones, volts):
    script = ("const K=require('./site/lessonkit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(K.spectrum(j.doc,j.settings,j.tones,j.volts)))})")
    job = {"doc": circuit.for_browser(doc), "settings": settings, "tones": tones, "volts": volts}
    return json.loads(subprocess.run(["node", "-e", script], input=json.dumps(job), text=True, capture_output=True, check=True, cwd=ROOT).stdout)


@pytest.mark.parametrize("name,settings", [("gentle", {"IN": 0.5}), ("hard", {"IN": 20}), ("one_side", {"IN": 20, "RBOT": 1e9}),
                                           ("uneven", {"IN": 1, "RS3": 1e9})])
def test_harmonics_match_ngspice(name, settings):
    """The lesson's spectrum: a steady 200 Hz tone through the diodes, measured both ways."""
    rate, f0, periods = 192000, 200, 8
    P = rate // f0
    t = np.arange(periods * P) / rate
    WORK.mkdir(exist_ok=True)
    table = WORK / f"harmonics_input_{name}.txt"
    np.savetxt(table, np.c_[t, np.sin(2 * np.pi * f0 * t)], fmt="%.10g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[{settings["IN"]}] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    spice_settings = {k: v for k, v in settings.items() if k != "IN"}
    ts, v = run_text(circuit.netlist(HARMONICS, spice_settings, source), f"harmonics_{name}", f"tran {1 / rate:.9g} {t[-1]:.9g} 0 {1 / rate:.9g}", ["v(a)"])
    y = np.interp(t, ts, v)[-4 * P:]
    want = 2 * np.abs(np.fft.rfft(y - y.mean())[[4 * k for k in range(1, 11)]]) / len(y)
    got = np.array(spectrum_in_browser(HARMONICS, settings, [f0], 1)["amps"][1:11])
    print(name, " ".join(f"{20 * np.log10(g / got[0]):6.1f}" for g in got))
    loud = want > want[0] * 1e-3   # every harmonic within 60 dB of the note
    print("ngspice", " ".join(f"{20 * np.log10(w / want[0]):6.1f}" for w in want))
    close = np.where(want > want[0] * 1e-2, 0.2, 1.5)  # 0.2 dB down to -40 dB, looser for the faint ones
    assert np.all((np.abs(db(got) - db(want)) < close)[loud])


RAT = circuit.load("rat")


@pytest.mark.parametrize("settings", [{}, {"DIST": 0.15, "FILTER": 0}, {"DIST": 1, "FILTER": 0.8}])
def test_rat_curve_matches_ngspice(settings):
    f, v = run_text(circuit.netlist(RAT, settings), f"rat_ac_{settings.get('DIST', 'x')}", "ac dec 20 20 16k", ["v(f)"])
    got = browser({"doc": circuit.for_browser(RAT), "settings": settings, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(abs(v)))) < .05


@pytest.mark.parametrize("name,settings", [("silicon", {}), ("leds", {"D1.model": "red-led", "D2.model": "red-led"}),
                                           ("no_diodes", {"RSW": 1e9, "DIST": 0.8})])
def test_rat_sound_matches_ngspice(name, settings):
    """Hard clipping to ground, and with no diodes the slow LM308 clipping and slewing on its own."""
    x = dry("lead")[: int(.4 * RATE)] * .2
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / f"rat_input_{name}.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(RAT, settings, source), f"rat_sound_{name}", f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}", ["v(f)"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    got = np.array(browser({"doc": circuit.for_browser(RAT), "settings": settings, "input": list(map(float, x))})["out"])
    skip = int(.05 * RATE)
    error = np.std(got[skip:] - want[skip:len(got)]) / np.std(want[skip:])
    print(name, f"peak {abs(want).max():.2f} V, error {error:.3%}")
    assert error < .03


POWER = circuit.load("power")
NOISE = {"RGTR": 1e9, "RQ": 1, "RINJ": 1}


@pytest.mark.parametrize("settings", [{}, {"BAT": 18, "GAIN": 0.4}, NOISE, {**NOISE, "CV": 1e-7}])
def test_power_curve_matches_ngspice(settings):
    """The boost, and noise on the supply making its way through the power section."""
    f, v = run_text(circuit.netlist(POWER, settings), f"power_ac_{len(settings)}_{settings.get('CV', 0)}", "ac dec 20 20 16k", ["v(out)"])
    got = browser({"doc": circuit.for_browser(POWER), "settings": settings, "freqs": list(f.real)})["gain"]
    assert np.max(abs(db(got) - db(abs(v)))) < .05


@pytest.mark.parametrize("settings", [{}, {"BAT": 18}, {"BAT": 7}, {"RFP": 1e3}, {"RFP": 1e5}], ids=str)
def test_the_op_amps_supply_current_matches_ngspice(settings):
    """The chip draws its 3 mA through the diode and filter resistor, and less once there's too little voltage to run on."""
    points = ("d", "vcc", "vref", "o")
    text = circuit.netlist(POWER, settings) + ".control\nop\nprint " + " ".join(f"v({p})" for p in points) + "\n.endc\n.end\n"
    WORK.mkdir(exist_ok=True)
    path = WORK / f"power_op_{'_'.join(f'{k}{v:g}' for k, v in settings.items()) or 'stock'}.cir"
    path.write_text(text)
    out = subprocess.run(["ngspice", "-b", str(path)], capture_output=True, text=True).stdout
    want = [float(next(l for l in out.splitlines() if l.strip().startswith(f"v({p})")).split("=")[1]) for p in points]
    script = ("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const j=JSON.parse(t);"
              "process.stdout.write(JSON.stringify(C.operating(j.doc,j.settings)))})")
    done = subprocess.run(["node", "-e", script], input=json.dumps({"doc": circuit.for_browser(POWER), "settings": settings}),
                          text=True, capture_output=True, check=True, cwd=ROOT)
    got = json.loads(done.stdout)
    assert [got[p] for p in points] == pytest.approx(want, abs=2e-3)
    if not settings:  # 3 mA for the op amp and 0.4 mA for the divider, through 100 ohms
        assert (got["d"] - got["vcc"]) / 100 == pytest.approx(3e-3 + got["vcc"] / 20e3, rel=1e-3)


def test_a_battery_straight_to_the_op_amp_isnt_moved_by_its_supply_current():
    """Every other op amp circuit here feeds its chip straight from the battery, so nothing extra is solved."""
    for name in ("rat", "tube-screamer", "ts-tone", "power"):
        script = ("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{"
                  "process.stdout.write(JSON.stringify(C.pieces(JSON.parse(t),{}).N.filter((n)=>/ supply$/.test(n.id)).length))})")
        done = subprocess.run(["node", "-e", script], input=json.dumps(circuit.for_browser(circuit.load(name))),
                              text=True, capture_output=True, check=True, cwd=ROOT)
        assert json.loads(done.stdout) == (1 if name == "power" else 0), name


@pytest.mark.parametrize("model,halves,chips", [("4558", 1, 1), ("4558", 2, 1), ("4558", 3, 2), ("LM308", 2, 2)])
def test_op_amps_in_one_chip_draw_its_supply_current_once(model, halves, chips):
    """Two halves of a 4558 are one chip, on 3 mA. A lone half still runs the whole chip, and an LM308 is one to a chip."""
    supply_a = float(circuit.models()["opamp"][model]["supply_a"])
    doc = {"title": "op amps behind a supply resistor", "output": "o1", "parts": {
        "BAT": {"kind": "battery", "value": 9, "pins": ["vb", "gnd"]},
        "IN": {"kind": "input", "pins": ["in", "gnd"]}, "CIN": {"kind": "capacitor", "value": 1e-7, "pins": ["in", "ref"]},
        "RS": {"kind": "resistor", "value": 100, "pins": ["vb", "vcc"]},
        "RA": {"kind": "resistor", "value": 1e4, "pins": ["vcc", "ref"]}, "RB": {"kind": "resistor", "value": 1e4, "pins": ["ref", "gnd"]}}}
    for i in range(1, halves + 1):  # each a follower, resting at half the supply with nothing to drive
        doc["parts"][f"U{i}"] = {"kind": "opamp", "model": model, "pins": {"plus": "ref", "minus": f"o{i}", "out": f"o{i}", "power": "vcc"}}
    text = circuit.netlist(doc) + ".control\nop\nprint v(vcc)\n.endc\n.end\n"
    WORK.mkdir(exist_ok=True)
    path = WORK / f"chips_{model}_{halves}.cir"
    path.write_text(text)
    out = subprocess.run(["ngspice", "-b", str(path)], capture_output=True, text=True).stdout
    want = float(next(l for l in out.splitlines() if l.strip().startswith("v(vcc)")).split("=")[1])
    script = ("const C=require('./site/circuit.js');let t='';process.stdin.on('data',d=>t+=d).on('end',()=>"
              "process.stdout.write(JSON.stringify(C.operating(JSON.parse(t),{}).vcc)))")
    got = json.loads(subprocess.run(["node", "-e", script], input=json.dumps(circuit.for_browser(doc)), text=True,
                                    capture_output=True, check=True, cwd=ROOT).stdout)
    assert got == pytest.approx(want, abs=1e-4)
    assert (9 - got) / 100 - got / 20e3 == pytest.approx(chips * supply_a, rel=5e-3)


@pytest.mark.parametrize("supply", (9, 18))
def test_power_sound_matches_ngspice(supply):
    """The same hot boost: clipping at the op amp's limits on 9 V, clean on 18 V."""
    settings = {"BAT": supply}
    x = dry("lead")[: int(.4 * RATE)] * .3
    WORK.mkdir(exist_ok=True)
    up, step = resample_poly(x, OVER, 1), 1 / (RATE * OVER)
    table = WORK / f"power_input_{supply}.txt"
    np.savetxt(table, np.c_[np.arange(len(up)) * step, up], fmt="%.8g")
    source = (f'AIN %vd([IN+ IN-]) fin\n.model fin filesource (file="{table}" amploffset=[0] amplscale=[1] '
              "timeoffset=0 timescale=1 timerelative=false amplstep=false)")
    t, v = run_text(circuit.netlist(POWER, settings, source), f"power_sound_{supply}", f"tran {step:.9g} {len(x) / RATE:.9g} 0 {step:.9g}", ["v(out)"])
    want = resample_poly(np.interp(np.arange(len(up)) * step, t, v), 1, OVER)
    got = np.array(browser({"doc": circuit.for_browser(POWER), "settings": settings, "input": list(map(float, x))})["out"])
    skip = int(.05 * RATE)
    error = np.std(got[skip:] - want[skip:len(got)]) / np.std(want[skip:])
    print(supply, f"peak {abs(want).max():.2f} V, error {error:.3%}")
    assert error < .03
