"""The site's colors: one palette, at the top of site/style.css, readable wherever it puts text."""

import re
from pathlib import Path

SITE = Path(__file__).parent.parent / "site"
CSS = (SITE / "style.css").read_text()
VARS = dict(re.findall(r"--([\w-]+):([^;}]+)", CSS[CSS.index(":root") : CSS.index("}")]))


def color(name):
    value = VARS[name].strip()
    while value.startswith("var("):
        value = VARS[value[6:-1]].strip()
    h = value[1:]
    return h if len(h) == 6 else "".join(c * 2 for c in h)


def contrast(a, b):
    def light(h):
        parts = [int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)]
        r, g, b = [v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4 for v in parts]
        return 0.2126 * r + 0.7152 * g + 0.0722 * b

    hi, lo = sorted((light(color(a)), light(color(b))), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def test_text_is_readable_on_every_surface():  # WCAG AA: 4.5 for text
    pairs = [(t, on) for t in ("ink", "soft", "link", "red", "good") for on in ("bg", "surface", "well")]
    pairs += [("on-action", "action"), ("on-action", "action-hover"), ("on-pick", "pick"), ("on-yellow", "yellow")]
    low = {p: round(contrast(*p), 2) for p in pairs if contrast(*p) < 4.5}
    assert not low


def test_lines_and_control_edges_stand_out():  # WCAG AA: 3 for anything drawn that carries meaning
    names = ("mine", "other", "mark", "draw", "trace2", "trace3", "trace4", "edge", "focus")
    low = {n: round(contrast(n, "surface"), 2) for n in names if contrast(n, "surface") < 3}
    assert not low


def test_pages_bring_no_colors_of_their_own():
    for page in SITE.glob("*.html"):
        assert not re.search(r"(?<!&)#[0-9a-fA-F]{3,8}\b(?=[^\w-])", re.sub(r'href="[^"]*"', "", page.read_text())), page.name


def test_every_variable_used_is_defined():
    for f in [*SITE.glob("*.html"), *SITE.glob("*.js"), *SITE.glob("*.css")]:
        assert set(re.findall(r"var\(--([\w-]+)", f.read_text())) <= set(VARS), f.name
