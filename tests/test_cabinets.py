"""The speaker cabinets (site/cabinets.js): reading impulse responses of every common kind, refusing bad files clearly, and
changing cabinet in the lessons and the editor without solving anything again."""
import base64
import hashlib
import json
import re
import struct

import numpy as np
import pytest

from tests.test_circuit_file import ROOT
from tests.test_player import node
from tests.test_site import HEARD, browser, page, site  # noqa: F401 (fixtures)

SHA = "c1d0a337732ae640"  # the file as its maker published it
READ = """const C = require("./site/cabinets.js"); let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => {
  const out = JSON.parse(t).map((f) => { const b = Uint8Array.from(Buffer.from(f, "base64")).buffer; try { const r = C.read(b); return { ir: Array.from(r.ir), notes: r.notes }; } catch (e) { return { error: e.message }; } });
  process.stdout.write(JSON.stringify(out)); });"""


def wav(x, rate=48000, bits=16, kind=1, extensible=False, extra=b""):
    x = np.atleast_2d(np.asarray(x, float).T).T
    if kind == 3:
        body = x.astype("<f4" if bits == 32 else "<f8").tobytes()
    elif bits == 8:
        body = (np.round(x * 127) + 128).astype(np.uint8).tobytes()
    elif bits == 24:
        body = b"".join(struct.pack("<i", int(v))[:3] for v in np.round(x.ravel() * (2 ** 23 - 1)))
    else:
        body = np.round(x * (2 ** (bits - 1) - 1)).astype(f"<i{bits // 8}").tobytes()
    n, frame = x.shape[1], x.shape[1] * bits // 8
    fmt = struct.pack("<HHIIHH", 0xfffe if extensible else kind, n, rate, rate * frame, frame, bits)
    if extensible:
        fmt += struct.pack("<HHIH", 22, bits, 0, kind) + bytes.fromhex("000000001000800000aa00389b71")
    chunks = b"fmt " + struct.pack("<I", len(fmt)) + fmt + extra + b"data" + struct.pack("<I", len(body)) + body
    return b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WAVE" + chunks


def read(*files):
    return node(READ, [base64.b64encode(f).decode() for f in files])


def ring(rate, seconds=.05, f=1000):
    t = np.arange(int(rate * seconds)) / rate
    return .8 * np.exp(-t * 200) * np.cos(2 * np.pi * f * t)


def test_every_common_kind_of_wav_reads_the_same():
    x = ring(48000)
    kinds = [dict(bits=8), dict(bits=16), dict(bits=24), dict(bits=32), dict(bits=32, kind=3), dict(bits=64, kind=3),
             dict(bits=24, extensible=True), dict(bits=16, extra=b"LIST" + struct.pack("<I", 3) + b"abc\0")]
    for kind, got in zip(kinds, read(*(wav(x, **k) for k in kinds))):
        assert "error" not in got, (kind, got)
        assert np.allclose(got["ir"], x, atol=.01 if kind["bits"] == 8 else 1e-4), kind


@pytest.mark.parametrize("rate", [22050, 44100, 88200, 96000, 192000])
def test_other_sample_rates_become_48_khz_with_the_same_tone(rate):
    got, = read(wav(ring(rate), rate, 32, 3))
    assert len(got["ir"]) == pytest.approx(2400, abs=40) and "converted" in got["notes"][0]
    level = lambda x, r, f: abs(np.sum(x * np.exp(-2j * np.pi * f * np.arange(len(x)) / r)))
    for f in (200, 1000, 5000):
        assert level(np.array(got["ir"]), 48000, f) == pytest.approx(level(ring(rate), rate, f), rel=.03), f


def test_stereo_silence_and_length_are_dealt_with():
    x = ring(48000)
    stereo, late, long = read(wav(np.stack([x, -x], 1)), wav(np.r_[np.zeros(4800), x]), wav(np.random.default_rng(1).uniform(-.5, .5, 96000)))
    assert np.allclose(stereo["ir"], x, atol=1e-3) and stereo["notes"] == ["left channel only"]
    assert len(late["ir"]) == len(x) + 16
    assert len(long["ir"]) == 48000 and abs(long["ir"][-1]) < .01 and long["notes"] == ["first second only"]


def test_a_bad_file_is_refused_in_plain_words():
    x, good = ring(48000), wav(ring(48000))
    cases = {"isn't a WAV": b"ID3 this is an mp3, really", "part of it is missing": good[:40], "can't read": wav(x, kind=17),
             "silent": wav(x * 0), "looks like a recording": wav(np.full(11 * 48000, .1)), "aren't numbers": wav(np.r_[x, np.nan], bits=32, kind=3),
             "makes no sense": wav(x, rate=100)}
    for words, got in zip(cases, read(*cases.values())):
        assert words in got.get("error", ""), (words, got.get("error"))
    assert "error" in read(b"")[0]


def test_the_built_in_cabinets_are_credited_unbranded_and_about_as_loud_as_each_other():
    credits, file = (ROOT / "site/cabinets/CREDITS.md").read_text(), ROOT / "site/cabinets/closed-back-4x12.wav"
    assert {f.name for f in file.parent.glob("*.wav")} == set(re.findall(r"`([\w-]+\.wav)`", credits))
    assert "CC0" in credits and hashlib.sha256(file.read_bytes()).hexdigest().startswith(SHA)
    got = node("""const C = require("./site/cabinets.js"), S = require("./site/sound.js"), fs = require("fs"), b = fs.readFileSync("site/cabinets/closed-back-4x12.wav");
    const x = Float32Array.from({ length: 96000 }, (_, i) => { let s = 0; for (const f of [110, 220, 330, 660, 1320, 2640]) s += Math.sin(2 * Math.PI * f * i / 48000) / 6; return s; });
    const irs = [S.speakerIR(), C.openBack(), C.read(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)).ir];
    process.stdout.write(JSON.stringify({ levels: irs.map((ir) => S.matched(x, C.even(ir), -21.5).level), names: C.LIST.map((c) => c.name + " " + c.about) }));""")
    assert max(got["levels"]) - min(got["levels"]) < 3
    assert not re.search(r"marshall|celestion|greenback|shure|sm57|fender|vox", " ".join(got["names"]), re.I)


SOLVES = """(() => { window.solves = 0; const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (m, ...rest) { if (m && (m.slice || m.state)) window.solves++; return post.call(this, m, ...rest); }; })()"""
SPECTRUM = """async () => { // how much treble there is next to the middle, in dB, over one whole pass of the riff (it changes with the notes)
  const a = new Float32Array(meter.frequencyBinCount), hz = meter.context.sampleRate / meter.fftSize, end = meter.context.currentTime + 7.1; let hi = 0, mid = 0;
  meter.smoothingTimeConstant = 0;
  while (meter.context.currentTime < end) { meter.getFloatFrequencyData(a); a.forEach((v, i) => { const f = i * hz, p = 10 ** (v / 10); if (f > 6500 && f < 12000) hi += p; else if (f > 300 && f < 2000) mid += p; }); await new Promise((r) => setTimeout(r, 80)); }
  return 10 * Math.log10(hi / mid); }"""


@pytest.mark.parametrize("where", ["learn.html?lesson=whole-amp", "editor.html?open=whole-amp"])
def test_changing_the_cabinet_changes_the_tone_and_solves_nothing(page, site, where):
    page.add_init_script(SOLVES)
    page.goto(site + where)
    page.wait_for_function("document.querySelector('#cabinet select')?.value === 'closed-4x12'")  # an amp starts on a real one
    page.click("#play")
    page.wait_for_function(HEARD, arg=.01, timeout=60000)
    page.wait_for_timeout(2500)
    solved, dark = page.evaluate("solves"), page.evaluate(SPECTRUM)
    page.select_option("#cabinet select", "none")
    page.wait_for_timeout(800)
    assert page.evaluate(SPECTRUM) > dark + 4
    page.select_option("#cabinet select", "open-1x12")
    page.wait_for_timeout(800)
    page.wait_for_function(HEARD, arg=.01, timeout=3000)  # (the riff has gaps of its own)
    assert page.evaluate("solves") == solved > 0
    page.reload()
    page.wait_for_function("document.querySelector('#cabinet select')?.value === 'open-1x12'")  # remembered


def test_your_own_file_plays_stays_in_the_browser_and_is_remembered(page, site):
    page.goto(site + "learn.html?lesson=tube-screamer")
    page.wait_for_function("document.querySelector('#cabinet select')?.value === 'simple'")  # a pedal has no amp after it
    sent = []
    page.on("request", lambda r: sent.append((r.method, r.url)))
    page.set_input_files("#cabinet input", {"name": "bad.wav", "mimeType": "audio/wav", "buffer": b"not a wav at all"})
    page.wait_for_function("document.querySelector('#msg').textContent.includes(\"isn't a WAV\")")
    assert page.input_value("#cabinet select") == "simple"
    page.set_input_files("#cabinet input", {"name": "My <b>cab</b>.wav", "mimeType": "audio/wav", "buffer": wav(ring(44100), 44100, 24)})
    page.wait_for_function("document.querySelector('#cabinet select').value === 'mine'")
    page.wait_for_function("document.querySelector('#msg').textContent.includes('converted from 44.1 kHz')")
    assert page.inner_text("#cabinet option[value=mine]") == "My <b>cab</b>"
    page.click("#play")
    page.wait_for_function(HEARD, arg=.01, timeout=30000)
    assert all(m == "GET" for m, _ in sent)
    page.reload()
    page.wait_for_function("document.querySelector('#cabinet select')?.value === 'mine'")


def test_the_menu_fits_a_phone(page, site):
    page.set_viewport_size({"width": 360, "height": 700})
    page.goto(site + "learn.html?lesson=champ")
    page.wait_for_selector("#cabinet select")
    assert page.evaluate("document.documentElement.scrollWidth") <= 360
