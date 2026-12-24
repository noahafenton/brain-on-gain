"""The compare page (site/amps.html) and its catalog (circuits/amps.yaml, engine/amps.py)."""
import json
import re

import pytest

from engine import amps
from engine.circuit import CircuitError
from tests.test_site import browser, site  # noqa: F401  (fixtures)

PLAN = amps.load()
ITEMS = PLAN["amps"] + PLAN["pedals"]
IDS = [i["id"] for i in ITEMS]


@pytest.mark.parametrize("item", ITEMS, ids=IDS)
def test_nothing_sent_to_the_page_names_a_maker(item):
    out = amps.for_browser(item)
    out.pop("lesson")  # the link to the lesson, which does use the real name
    text = json.dumps(out, ensure_ascii=False)
    assert not (found := amps.BRANDS.search(text)), found
    assert '"why"' not in text


def test_a_makers_name_in_the_catalog_is_refused(monkeypatch):
    monkeypatch.setattr(amps.yaml, "safe_load", lambda _: {"amps": [{**ITEMS[0], "spot": "It says Fender on the front."}], "pedals": []})
    with pytest.raises(CircuitError, match="names a maker"):
        amps.load()


def open_amp(page, site, name):
    page.goto(f"{site}amps.html?amp={name}", wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#should-0')?.textContent.includes('V')", timeout=30000)


@pytest.fixture
def page(browser, site):
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    page = context.new_page()
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    yield page
    context.close()
    assert not problems, problems


def heading(page, text):
    page.wait_for_function("(t) => document.querySelector('#verdict h2')?.textContent.includes(t)", arg=text, timeout=30000)


def fill(page, name, value):
    page.fill(f"[data-reading={name}]", value)


def test_the_list_opens_every_amp_and_every_point_is_on_its_drawing(page, site):
    page.goto(site + "amps.html", wait_until="domcontentloaded")
    page.wait_for_selector(".card")
    assert page.locator(".card").count() == len(ITEMS)
    for item in ITEMS:
        open_amp(page, site, item["id"])
        rows = page.locator("[data-reading]").count()
        assert rows >= 4 and page.locator("#circuit .mark").count() == rows, item["id"]
        assert page.locator("#danger").is_visible() == (item in PLAN["amps"]), item["id"]
        seen = page.locator("main#bench").inner_text() + page.locator("main#bench").inner_html()
        assert not (found := amps.BRANDS.search(seen)), (item["id"], found)


def test_typing_readings_names_the_part_and_they_are_still_there_later(page, site):
    open_amp(page, site, "tweed-5")
    fill(page, "bplus", "351 V"); fill(page, "k3", "28")
    heading(page, "could explain this")
    assert "Measure next" in page.inner_text("#verdict")
    page.click("#verdict [data-goto]")
    assert page.evaluate("document.activeElement.dataset.reading") == "g3"
    page.keyboard.type("9,5")  # a comma is a decimal point in much of the world
    heading(page, "One part would explain this")
    assert "C2" in page.inner_text("#verdict") and "letting DC through" in page.inner_text("#verdict")
    assert page.locator("#circuit .mark.high").count() == 2
    page.reload(wait_until="domcontentloaded")
    heading(page, "One part would explain this")
    assert page.input_value("[data-reading=g3]") == "9,5"
    page.on("dialog", lambda d: d.accept())
    page.click("#clear")
    heading(page, "Type in what your meter reads")


def test_a_reading_that_isnt_a_number_says_so_and_isnt_used(page, site):
    open_amp(page, site, "clean-boost")
    fill(page, "c", "about five")
    page.wait_for_function("document.querySelector('.volts .bad .state')?.textContent === 'Not a voltage'")
    heading(page, "Type in what your meter reads")
    fill(page, "c", "5340 mV")
    heading(page, "in range")


def test_lost_bias_says_switch_off_whatever_else_it_finds(page, site):
    open_amp(page, site, "tweed-45")
    fill(page, "xa", "-46")
    page.wait_for_function("document.querySelector('#circuit .mark.ok')")
    assert page.locator(".stop-now").count() == 0
    fill(page, "xa", "-3")
    page.wait_for_selector(".stop-now")
    assert "Switch the amp off now" in page.inner_text("#verdict")


def test_the_wall_voltage_moves_the_chart(page, site):
    open_amp(page, site, "tweed-5")
    volts = lambda: float(re.match(r"\d+", page.inner_text("#should-0"))[0])
    before = volts()
    page.fill("#wall", "126")
    page.wait_for_function("(b) => parseFloat(document.querySelector('#should-0').textContent) > b", arg=before, timeout=30000)
    assert volts() / before == pytest.approx(1.05, abs=0.01)


def test_it_fits_a_phone(browser, site):
    page = browser.new_page(viewport={"width": 375, "height": 812})
    open_amp(page, site, "tweed-45")
    # the page clips what sticks out, so measure the table and its boxes themselves
    assert page.evaluate("[...document.querySelectorAll('#panel .box, #chart table, #chart input')].every((e) => e.getBoundingClientRect().right <= 375)")
    page.close()
