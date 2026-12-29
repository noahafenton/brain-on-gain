"""Write the finished site to dist/.

index.html is the front page, with a live tone knob (circuits/tone-knob).
overdrive.html is the guided builder, which solves the circuit in the browser.
tone.html opens up the tone knob, solving circuits/ts-tone/circuit.yaml in the browser.
editor.html draws circuits from catalog parts (catalog.json), and opens any lesson's circuit.
Its repair mode (editor.html?repair=<name>) breaks parts from circuits/<name>/repair.yaml, and its
practice mode (editor.html?practice=<name>) sets meter tasks from circuits/<name>/meter.yaml.
amps.html (Amp Bench) compares the voltages in your own amp with a working one's (amps/, from circuits/amps.yaml).
quick.html is the original comparison page, rendered here with ngspice.
Every page starts with the same bar: <!--BAR:area--> in site/ becomes bar(area) here,
and ends with the same copyright line, in place of <!--COPYRIGHT-->."""
import hashlib
import json
import os
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import numpy as np
from scipy.io import wavfile
from engine import amps, catalog, circuit, practice, repair
from engine import lesson as lessons
from engine.mix import finish
from engine.render import INPUT_PEAK, RATE, dry, lesson, render
from engine.sim import CIRCUITS, ROOT, WORK

CIRCUIT, RIFFS = "tube-screamer", ["lead", "chords"]
SCOPE = dict(riff="lead", start=.9745, seconds=.014)
DIST = ROOT / "dist"
PAGES = ["tube-screamer", "ts-tone", "tone-knob"]  # circuits the browser solves from their circuit.yaml
VOLT = 16384        # the clipped riffs are stored as 16-bit numbers with this many per volt


def mp3(x, path):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(RATE), "-ac", "1", "-i", "-",
                    "-c:a", "libmp3lame", "-b:a", "192k", str(path)],
                   input=(x * 32767).astype("<i2").tobytes(), check=True)


def version():
    """The commit this was built from, marked if there are uncommitted changes."""
    if os.environ.get("GITHUB_SHA"):
        return os.environ["GITHUB_SHA"][:7]
    git = lambda *a: subprocess.run(["git", *a], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    return (git("rev-parse", "HEAD")[:7] or "unknown") + (" plus local changes" if git("status", "--porcelain") else "")


def clipped(riff):
    """The stock clipping stage's output for a riff, in volts. Kept between builds, since ngspice takes a while."""
    inputs = [CIRCUITS / CIRCUIT / "stage.cir", CIRCUITS / "parts.lib", ROOT / "samples" / f"{riff}.wav",
              ROOT / "engine" / "render.py", ROOT / "engine" / "sim.py"]
    key = hashlib.sha256(b"".join(p.read_bytes() for p in inputs)).hexdigest()[:16]
    saved = WORK / f"clipped_{riff}_{key}.npy"
    if not saved.exists():
        WORK.mkdir(exist_ok=True)
        np.save(saved, render(CIRCUIT, {"id": "stock_clipped"}, riff)[0])
    return np.load(saved)


AREAS = {"learn": ("course.html", "Learn"), "design": ("editor.html", "Design"), "amps": ("amps.html", "Amp Bench")}


COPYRIGHT = "<p>© 2026 Noah Fenton. All rights reserved, except for recordings and other work credited to other people.</p>"


def bar(area):
    """The bar at the top of every page, with the area the page belongs to marked (home and none mark no area)."""
    assert area in {*AREAS, "home", "none"}, area
    links = "".join(f'<a href="{href}" data-area="{key}"{" aria-current=\"true\"" if key == area else ""}>{name}</a>'
                    for key, (href, name) in AREAS.items())
    home = ' aria-current="page"' if area == "home" else ""
    return (f'<header class="sitebar"><a class="brand" href="index.html"{home}>Your Brain on Gain</a>'
            f'<nav aria-label="Site">{links}</nav><span id="account" class="account"></span></header>')


def guided(dist):
    """The browser-solved pages: static files, riffs, circuits, and a version stamp."""
    shutil.copytree(ROOT / "site", dist)
    (dist / "audio").mkdir()
    (dist / "circuits").mkdir()
    for riff in RIFFS:
        wavfile.write(dist / "audio" / f"{riff}.wav", RATE, (dry(riff) / INPUT_PEAK * 32000).astype("<i2"))
    with ThreadPoolExecutor() as pool:
        for riff, x in zip(RIFFS, pool.map(clipped, RIFFS)):
            assert abs(x).max() < 32767 / VOLT, "the clipped riff is too big to store"
            wavfile.write(dist / "audio" / f"{riff}_clip.wav", RATE, np.round(x * VOLT).astype("<i2"))
    for name in PAGES:
        (dist / "circuits" / f"{name}.json").write_text(json.dumps(circuit.for_browser(circuit.load(name))))
    (dist / "lessons").mkdir()
    for path in sorted(CIRCUITS.glob("*/lesson.yaml")):
        (dist / "lessons" / f"{path.parent.name}.json").write_text(json.dumps(lessons.for_browser(path.parent.name), ensure_ascii=False))
    for name in repair.names():
        (dist / "lessons" / f"repair-{name}.json").write_text(json.dumps(repair.for_browser(name), ensure_ascii=False))
    for name in practice.names():
        (dist / "lessons" / f"practice-{name}.json").write_text(json.dumps(practice.for_browser(name), ensure_ascii=False))
    (dist / "lessons" / "course.json").write_text(json.dumps(lessons.course(), ensure_ascii=False))
    amps.write(dist / "amps")
    (dist / "catalog.json").write_text(json.dumps(catalog.for_browser(), ensure_ascii=False))
    (dist / "config.json").write_text("{}\n")  # accounts off; the pipeline fills this in when it deploys
    for page in dist.glob("*.html"):
        text, found = re.subn(r"<!--BAR:(\w+)-->", lambda m: bar(m[1]), page.read_text())
        assert found == 1, f"{page.name} needs one <!--BAR:area-->"
        assert text.count("<!--COPYRIGHT-->") == 1, f"{page.name} needs one <!--COPYRIGHT-->"
        page.write_text(text.replace("<!--COPYRIGHT-->", COPYRIGHT))
    stamp = (("{{COMMIT}}", version()), ("{{BUILT}}", datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")))
    for page in ("index.html", "overdrive.html", "tone.html", "learn.html", "course.html", "editor.html", "amps.html"):
        text = (dist / page).read_text()
        for mark, value in stamp:
            assert mark in text
            text = text.replace(mark, value)
        (dist / page).write_text(text)


def main():
    info = lesson(CIRCUIT)
    shutil.rmtree(DIST, ignore_errors=True)
    guided(DIST)
    jobs = [(r, s) for r in RIFFS for s in info["swaps"]]
    with ThreadPoolExecutor() as pool:
        results = list(pool.map(lambda j: render(CIRCUIT, j[1], j[0]), jobs))
    x = dry(SCOPE["riff"])
    start = int(SCOPE["start"] * RATE)
    while not x[start] <= 0 < x[start + 1]:
        start += 1
    stop, waves = start + int(SCOPE["seconds"] * RATE), {}
    for (riff, swap), (clip, out) in zip(jobs, results):
        mp3(finish(out.copy()), DIST / "audio" / f"{riff}_{swap['id']}.mp3")
        if riff == SCOPE["riff"]:
            waves[swap["id"]] = [round(float(v), 3) for v in clip[start:stop:2]]
    page = (DIST / "quick.html").read_text()
    parts = [[s["id"], s["button"], s["title"], s["text"]] for s in info["swaps"]]
    for mark, value in (("/*WAVES*/", waves), ("/*PARTS*/", parts)):
        assert mark in page
        page = page.replace(mark, json.dumps(value, ensure_ascii=False).replace("<", "\\u003c"))
    (DIST / "quick.html").write_text(page)
    print(f"built {len(jobs)} clips into {DIST}")


if __name__ == "__main__":
    main()
