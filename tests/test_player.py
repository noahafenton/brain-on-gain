"""Playing a riff while its circuit changes: the player that crossfades between versions (site/player-worklet.js), a run that
stops and carries on (Circuit.running), and the quick answer to a knob that the workers give before the exact one (site/pool.js)."""
import json
import subprocess

import pytest

from engine import circuit
from tests.test_blocks import settings
from tests.test_circuit_file import ROOT
from tests.test_site import browser, page, site  # noqa: F401 (fixtures)


def node(script, data=None):
    done = subprocess.run(["node", "-e", script], input=json.dumps(data), text=True, capture_output=True, cwd=ROOT)
    assert done.returncode == 0, done.stderr[-2000:]
    return json.loads(done.stdout)


RESUME = """const C = require("./site/circuit.js"), S = require("./site/sound.js");
let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => {
  const { doc, settings } = JSON.parse(t), x = Float32Array.from({ length: 9600 }, (_, i) => 0.2 * Math.sin(i * 0.05) * Math.min(1, i / 200));
  const start = C.idle(doc, settings) || undefined, run = (input, opts) => C.run(doc, settings, input, S.RATE, S.OVER, S, [], [], opts).out;
  const whole = run(x, { start }), steps = C.running(doc, settings, x, S.RATE, S.OVER, S, [], [], { start, pace: true });
  let at; for (let i = 0; i < 5; i++) at = steps.next().value;
  const state = at.state(), n = at.done / at.over;
  let r; do r = steps.next(); while (!r.done);
  const rest = run(x.subarray(n - 32), { start: state, from: at.done, lead: 32 });
  let paced = 0, resumed = 0, top = 0;
  whole.forEach((v, i) => { top = Math.max(top, Math.abs(v)); paced = Math.max(paced, Math.abs(v - r.value.out[i])); if (i > n + 16) resumed = Math.max(resumed, Math.abs(v - rest[i - n])); });
  process.stdout.write(JSON.stringify({ paced: paced / top, resumed: resumed / top, whole: Number.isInteger(n) }));
});"""


@pytest.mark.parametrize("name,close", [("champ", 1e-6), ("bassman", 2e-6), ("valco-15", 2e-6), ("tube-screamer", 1e-5), ("fuzz", 3e-3)])
def test_a_run_carries_on_from_a_saved_state_as_if_it_had_never_stopped(name, close):
    """(The fuzz's hardest steps can settle a little differently, since which junctions are idle isn't part of the state.)"""
    doc = circuit.load(name)
    got = node(RESUME, {"doc": circuit.for_browser(doc), "settings": settings(doc)})
    assert got["whole"], "a pause has to fall on a whole sample"
    assert got["paced"] == 0 and got["resumed"] < close, got


WORKLET = """const fs = require("fs"), vm = require("vm");
const box = { currentFrame: 0, sampleRate: 48000, Float32Array, Map, Math, Number, Infinity, NaN };
box.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {} }; } };
box.registerProcessor = (_, P) => { box.P = P; };
vm.createContext(box); vm.runInContext(fs.readFileSync("site/player-worklet.js", "utf8"), box);
const p = new box.P(), N = 48000, wave = (a, dc = 0) => Float32Array.from({ length: N }, (_, i) => dc + a * Math.sin(2 * Math.PI * 100 * i / N));
const play = (n) => { const all = []; for (let i = 0; i < n; i += 128) { const out = new Float32Array(128); p.process([], [[out]]); all.push(...out); box.currentFrame += 128; } return all; };
const top = (x) => x.reduce((a, v) => Math.max(a, Math.abs(v)), 0), jump = (x) => x.reduce((a, v, i) => (i ? Math.max(a, Math.abs(v - x[i - 1])) : 0), 0);
p.take({ start: 0 }); p.take({ track: "a", aim: 1 });
"""


def test_a_finished_version_takes_over_without_a_click():
    got = node(WORKLET + """
    p.take({ track: "a", id: 1, full: wave(100, 300), length: N, dc: 300, gain: 0.002 });
    const before = play(12800);
    p.take({ track: "a", id: 2, full: wave(10, -5), length: N, dc: -5, gain: 0.05 });
    const after = play(12800);
    process.stdout.write(JSON.stringify([top(before), top(after.slice(6400)), jump([...before.slice(6400), ...after]), p.tracks.get("a").layers.length]));""")
    assert got[0] == pytest.approx(.2, rel=.02) and got[1] == pytest.approx(.5, rel=.02)
    assert got[2] < .5 * 2 * 3.1416 * 100 / 48000 * 1.1  # no step steeper than the louder wave's own slope
    assert got[3] == 1  # the old one is let go


def test_a_version_still_being_solved_plays_as_far_as_it_goes_and_then_the_old_one_is_back():
    got = node(WORKLET + """
    p.take({ track: "a", id: 1, full: wave(1), length: N, dc: 0, gain: 0.2 });
    play(6400);
    const part = wave(1); // pieces of the new version, in volts, from sample 9600 up to 19200
    p.take({ track: "a", id: 2, length: N, dc: 0, gain: 0.4 });
    p.take({ track: "a", id: 2, length: N, piece: part.slice(9600, 14400), at: 9600 });
    p.take({ track: "a", id: 2, length: N, piece: part.slice(14400, 19200), at: 14400, lead: part.slice(14016, 14400), leadAt: 14016 });
    const x = play(19200), at = (a, b) => top(x.slice(a - 6400, b - 6400));
    process.stdout.write(JSON.stringify([at(6400, 9600), at(12000, 17000), at(20000, 25600), jump(x), x.every(Number.isFinite)]));""")
    assert got[0] == pytest.approx(.2, rel=.02) and got[1] == pytest.approx(.4, rel=.02) and got[2] == pytest.approx(.2, rel=.02)
    assert got[3] < .4 * 2 * 3.1416 * 100 / 48000 * 1.1 and got[4]


def test_a_guess_at_the_loudness_never_lets_a_peak_clip():
    got = node(WORKLET + """
    const part = wave(1).map((v, i) => (i > 14400 ? 20 * v : v)); // it starts quiet, and the guess is made for that
    p.take({ track: "a", id: 1, length: N, dc: 0, gain: 0.4 });
    p.take({ track: "a", id: 1, length: N, piece: part.slice(0, 9600), at: 0 }); play(4800);
    p.take({ track: "a", id: 1, length: N, piece: part.slice(9600, 24000), at: 9600 });
    process.stdout.write(JSON.stringify([top(play(9600)), top(play(9600))]));""")
    assert got[0] < 1 and .7 < got[1] < .9


def test_dropping_a_riff_silences_it_and_late_pieces_of_it_are_ignored():
    got = node(WORKLET + """
    p.take({ track: "a", id: 1, full: wave(1), length: N, dc: 0, gain: 0.2 });
    play(6400); p.take({ drop: 4 });
    p.take({ track: "a", id: 3, full: wave(1), length: N, dc: 0, gain: 0.9 });
    play(2560); const quiet = top(play(2560));
    p.take({ track: "a", id: 5, full: wave(1), length: N, dc: 0, gain: 0.3 });
    play(2560); process.stdout.write(JSON.stringify([quiet, top(play(2560))]));""")
    assert got[0] == 0 and got[1] == pytest.approx(.3, rel=.02)


def test_matching_through_an_impulse_response_agrees_with_the_filter_it_came_from():
    got = node("""const S = require("./site/sound.js");
    const x = Float32Array.from({ length: 96000 }, (_, i) => 5 + 3 * Math.sin(i * 0.04) * Math.exp(-(i % 12000) / 5000) + Math.sin(i * 0.3));
    const own = S.master(x.map((v) => v - 5), -21.5), m = S.matched(x, S.speakerIR(), -21.5), top = own.audio.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    const y = S.convolve(Float64Array.from(x, (v) => (v - m.dc) * m.gain), S.speakerIR());
    let off = 0; for (let i = 24000; i < 90000; i++) off = Math.max(off, Math.abs(y[i] - own.audio[i]));
    process.stdout.write(JSON.stringify([m.level - own.level, off / top]));""")
    assert abs(got[0]) < .05 and got[1] < .01


QUICK = """async ({ name, knob, to, place }) => {
  const doc = (await (await fetch(`lessons/${name}.json`)).json()).circuit, S = Sound, d = new DataView(await (await fetch("audio/lead.wav")).arrayBuffer());
  const x = new Float32Array((d.byteLength - 44) / 2); let top = 0;
  for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i] = d.getInt16(44 + 2 * i, true) / 32768));
  for (let i = 0; i < x.length; i++) x[i] *= 0.3 / top;
  const pool = Pool.make(() => {}), got = new Float32Array(x.length).fill(NaN); let ids = 0, guess = null, adjusted = null, lines = 0, from = null; // from: where the first part starts, the one that judges the loudness
  
  pool.cabinet(S.speakerIR()); pool.doc(doc); pool.riff("lead", x);
  pool.lines().forEach((port) => { port.onmessage = ({ data: m }) => { if (m.gain !== undefined) { guess = m; port.first = true; } if (m.piece && port.first) { from = m.at; port.first = false; } if (m.piece) got.set(m.piece, m.at); lines++; }; });
  const player = { nextId: () => ++ids, place: () => place, adjust: (track, id, gain) => { adjusted = gain; } }, ask = (v, was) => pool.render({ track: "t", riff: "lead", settings: { [knob]: v }, was, player });
  const first = await ask(0.5), dropped = [ask(0.51, first), ask(0.52, first), ask(0.55, first)]; // still turning
  const early = await Promise.all(dropped.map((p, k) => (k < 2 ? p : null)));
  await dropped[2]; got.fill(NaN); guess = null;
  const exact = await ask(to, first);
  await new Promise((r) => setTimeout(r, 100));
  const err = (a, b) => { let e = 0, w = 0, n = 0; for (let i = a; i < b; i++) { if (Number.isNaN(got[i])) continue; const v = exact.raw[i] - exact.dc; e += (got[i] - guess.dc - v) ** 2; w += v * v; n++; } return [Math.sqrt(e / w), n]; };
  const gap = got.findIndex((v) => Number.isNaN(v)), wraps = got.subarray(from).some((v) => Number.isNaN(v)) ? null : gap < 0 ? x.length : gap;
  return { superseded: early.filter((v) => v === null).length, from, start: err(from, from + 1200), rest: err(from + 1200, x.length), louder: 20 * Math.log10(adjusted / exact.gain), states: exact.states.length, wraps, top: err(0, 4800) };
}"""


@pytest.mark.parametrize("name,knob,to,place", [
    ("champ", "VOLUME", .8, 96000), ("champ", "VOLUME", .2, 96000), ("champ", "VOLUME", .2, 200000), ("tube-screamer", "TONE", .9, 96000)])
def test_a_knob_is_answered_from_where_the_riff_is_playing_and_the_answer_is_right(page, site, name, knob, to, place):
    """(The riff is quiet at 200000, where there's little to judge the loudness by.)"""
    page.goto(site + "learn.html?lesson=" + name)
    page.wait_for_selector("#steps button")
    got = page.evaluate(QUICK, {"name": name, "knob": knob, "to": to, "place": place})
    assert got["superseded"] >= 1, "versions the knob has already moved past are dropped"
    assert place < got["from"] < place + 24000
    assert got["start"][0] < .06 and got["rest"][0] < .02 and got["rest"][1] > 20000, got
    assert abs(got["louder"]) < 3, "it comes in at about the right loudness"
    assert got["states"] > 100


def test_a_knob_turned_near_the_riffs_end_is_still_heard_as_it_starts_again(page, site):
    page.goto(site + "learn.html?lesson=champ")
    page.wait_for_selector("#steps button")
    got = page.evaluate(QUICK, {"name": "champ", "knob": "VOLUME", "to": .8, "place": 325000})
    assert got["wraps"] is not None and got["wraps"] > 4800, "no gap up to the end, nor at the start of the next pass"
    assert got["top"][0] < .05, got
