"""Opens the site in a real browser, clicks through the lesson, and fails if any step is silent."""
import functools
import os
import re
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import pytest
from playwright.sync_api import Error, sync_playwright
from build import guided
from engine.sim import ROOT

AUDIBLE = .01  # rms. A normal step peaks near 0.1; the hidden Real volume bug measured 0.0007.
LISTEN = """(() => {  // put a meter in front of the speakers
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (!(to instanceof AudioDestinationNode)) return connect.call(this, to, ...rest);
    if (!window.meter || meter.context !== this.context) {
      window.meter = this.context.createAnalyser();
      meter.fftSize = 8192;
      connect.call(meter, to);
    }
    return connect.call(this, meter);
  };
})()"""
HEARD = """(limit) => {
  if (!window.meter) return false;
  const a = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(a);
  return Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length) > limit;
}"""


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    folder = tmp_path_factory.mktemp("site") / "dist"
    guided(folder)
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=folder))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/"
    server.shutdown()


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        for options in ({"channel": "chrome"}, {}):  # installed Chrome first, then Playwright's own
            try:
                found = p.chromium.launch(**options)
                break
            except Error:
                found = None
        if not found:
            if os.environ.get("CI"):
                pytest.fail("no browser to test the site in")
            pytest.skip("install Google Chrome, or run: playwright install chromium")
        yield found
        found.close()


@pytest.fixture
def page(browser, site):
    page = browser.new_page()
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.add_init_script(LISTEN)
    page.goto(site + "overdrive.html", wait_until="domcontentloaded")
    yield page
    page.close()
    assert not problems, problems


# How long a lesson may take to sound, in ms, beyond the usual 12 s. None now: the whole amp, from the wall through a real
# supply, took 15 s on a 2-core machine in JavaScript, and about 6 s with the WebAssembly kernel (kernel/kernel.c).
SLOW = {}

# Steps that open with next to nothing coming out at their true level, on purpose: every tone knob on 0, or the guitar's
# volume turned down. (lesson, step id): the rms to listen for with Real volume off. The tone stack on 0 shorts its output to
# ground, so even then there's little left to turn up (it peaks near 0.006).
HUSHED = {("tone-stack", "interact"): .002, ("guitar-knobs", "volume"): AUDIBLE}


def hear(page, where, within=12000, limit=AUDIBLE):
    page.wait_for_timeout(300)  # let the previous sound fade out of the meter
    try:
        page.wait_for_function(HEARD, arg=limit, timeout=within)
    except Error:
        pytest.fail(f"silent: {where}. Message on the page: {page.inner_text('#msg')!r}")


def test_every_step_makes_sound(page):
    page.click("#play")
    hear(page, "Signal")
    for step in ("boost", "bass", "clip", "smooth", "tone"):
        page.click(f"#s-{step}")
        hear(page, f"{step}, before adding the part")
        page.click("#add")
        hear(page, f"{step}, with the part")
        page.click("#ab-without")
        hear(page, f"{step}, without the part")
    page.click("#s-design")
    for i in range(page.locator("[data-recipe]").count()):
        page.click(f"#recipe-{i}")
        hear(page, f"recipe {i}")
    page.click("#riff-chords")
    hear(page, "chords")


def test_real_volume_does_not_follow_you_to_a_page_without_the_switch(page):
    page.click("#play")
    page.click("#s-clip")
    page.click("#add")
    page.check("#real")
    page.click("#s-signal")
    assert not page.is_visible("#real")
    hear(page, "Signal, after using Real volume")


def test_phone(browser, site):
    """Touch, a small screen, and a stand-in for the iPhone setting that keeps sound on in silent mode."""
    phone = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=3)
    page = phone.new_page()
    page.add_init_script(LISTEN)
    page.add_init_script("Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' } })")
    page.goto(site + "overdrive.html", wait_until="domcontentloaded")
    page.tap("#play")
    hear(page, "Signal, on a phone")
    assert page.evaluate("navigator.audioSession.type") == "playback"
    page.tap("#s-clip")
    page.tap("#add")
    hear(page, "Clip, on a phone")
    assert page.evaluate("document.documentElement.scrollWidth") <= 390, "the page scrolls sideways"
    phone.close()


def test_page_shows_its_version(page):
    assert re.match(r"Version ([0-9a-f]{7}|unknown).*, built .*\d{4}", page.inner_text("#version"))


def test_tone_lesson_makes_sound_on_every_step(page, site):
    page.goto(site + "tone.html", wait_until="domcontentloaded")
    page.click("#play")
    hear(page, "tone lesson, the knob")
    for step in ("cut", "drain", "end", "design"):
        page.click(f"#s-{step}")
        hear(page, f"tone lesson, {step}")
        page.click("#ab-without")
        hear(page, f"tone lesson, {step}, compared")
        page.click("#ab-with")
    page.fill("#c-TONE-track", "0")
    page.dispatch_event("#c-TONE-track", "input")
    assert "1k track" in page.inner_html("#circuit")
    hear(page, "tone lesson, smallest track")


def test_tone_lesson_text_comes_from_the_circuit_file(page, site):
    page.goto(site + "tone.html", wait_until="domcontentloaded")
    page.click("#s-end")
    assert "8.5 dB" in page.inner_text("#now")  # turning from 9 to 10, worked out live from the stock parts
    page.click('[data-id="C5"].part')
    assert "Treble-cut capacitor" in page.inner_text("#tip")


LESSONS = sorted(p.parent.name for p in (ROOT / "circuits").glob("*/lesson.yaml"))


@pytest.mark.parametrize("lesson", LESSONS)
def test_every_lesson_step_makes_sound(page, site, lesson):
    errors = []  # a broken drawing or formula shows up here, even when the sound is fine
    page.on("console", lambda m: m.type == "error" and "Failed to load resource" not in m.text and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", lambda r: r.status >= 400 and not r.url.endswith("favicon.ico") and errors.append(f"{r.status} {r.url}"))
    page.goto(site + f"learn.html?lesson={lesson}", wait_until="domcontentloaded")
    page.wait_for_selector("#steps button")
    if page.locator("#player").is_hidden():  # nothing to hear (a power supply): every step shows its scope instead
        for step in page.locator("#steps button").all_inner_texts():
            page.click(f"#steps button:text-is('{step}')")
            assert page.locator("#curve path").count() > 5 and "The voltage over time" in page.inner_text("#curvecap"), step
            assert "{" not in page.inner_text("#panel"), step
        assert not page.locator("text=Open in the editor").count()
        assert not errors, f"{lesson}: {errors[:3]}"
        return
    page.click("#play")
    for step in page.locator("#steps button").all_inner_texts():
        page.click(f"#steps button:text-is('{step}')")
        hushed = HUSHED.get((lesson, page.get_attribute("#steps [aria-current]", "id").removeprefix("s-")))
        if hushed:
            page.uncheck("#real")
        hear(page, f"{lesson}, {step}", SLOW.get(lesson, 12000), hushed or AUDIBLE)
        if page.is_visible("#ab-without"):
            page.click("#ab-without")
            if page.is_checked("#real"):
                # Real volume plays the quieter version at its true level, which can be 30 dB down (your guitar
                # straight in, next to a 12AX7's gain): too quiet for this meter. Check it loudness-matched instead.
                page.click("#real")
            hear(page, f"{lesson}, {step}, compared", SLOW.get(lesson, 12000))
            page.click("#ab-with")
    assert not errors, f"{lesson}: {errors[:3]}"


def test_real_volume_lets_the_tone_stack_go_silent(page, site):
    """With every tone knob on 0 the amp goes almost silent (under 0.0001 rms), and Real volume plays it that way. Loudness-matched,
    it's never below 0.0005 for more than about 2 s. The wait also lets the last step's sound finish on a slow machine."""
    page.goto(site + "learn.html?lesson=tone-stack", wait_until="domcontentloaded")
    page.click("#s-interact")
    page.uncheck("#real")
    page.click("#play")
    hear(page, "all on 0, loudness-matched", limit=.002)
    page.check("#real")
    quiet_for = f"""(ms) => {{
      const now = performance.now();
      if (({HEARD})(.0005)) window.lastHeard = now;
      return now - (window.lastHeard ??= now) > ms;
    }}"""
    page.wait_for_function(quiet_for, arg=4000, timeout=20000, polling=50)


def test_the_page_does_not_slide_when_it_opens(page, site):
    """On a wide screen the lesson list is there from the start. It once slid in, on some loads, and dragged the page along,
    so a tap could miss. That took a page laid out before the list opened and not again until the next frame, so this
    makes sure of both."""
    page.add_init_script("""(() => {
      const ask = window.matchMedia, frame = window.requestAnimationFrame;
      window.matchMedia = (q) => { if (!document.body?.classList.contains('navopen')) document.body?.offsetWidth; return ask.call(window, q); };
      window.requestAnimationFrame = (f) => {
        if (!document.body?.classList.contains('navopen')) return frame.call(window, f);
        window.requestAnimationFrame = frame; // the list has just opened: its next frame comes at once
        f(performance.now());
        return 0;
      };
      window.slid = [];
      addEventListener('transitionrun', (e) => { if (e.target === document.body || e.target.id === 'coursenav') slid.push(e.propertyName); }, true);
    })()""")
    page.goto(site + "learn.html?lesson=triode-stage", wait_until="domcontentloaded")
    page.wait_for_selector("#steps button")
    page.wait_for_function("document.body.classList.contains('navready')")
    page.wait_for_timeout(300)
    assert page.evaluate("document.body.classList.contains('navopen')")
    assert page.evaluate("slid") == []


def open_question(page, step):
    page.click(f"#s-{step}")
    page.locator("details.deeper:has(.predict) summary").click()
    page.wait_for_selector("#guess")


def test_questions_are_checked_by_the_simulator(page, site):
    page.goto(site + "learn.html?lesson=guitar-knobs", wait_until="domcontentloaded")
    open_question(page, "tone")
    page.fill("#guess", "6.7 kHz")
    page.click("#answer button")
    assert "Too high" in page.inner_text(".predict")
    page.fill("#guess", "670 Hz")
    page.click("#answer button")
    reply = page.inner_text(".predict")  # still open, though the panel was drawn again
    assert "Right." in reply and "610 Hz" in reply  # the textbook answer, and what the simulated guitar does
    assert page.evaluate("Progress.read().lessons['guitar-knobs'].answered") == {"tone": True}


def test_a_question_leaves_the_circuit_alone_and_the_knobs_leave_the_question_alone(page, site):
    """The tone question is about the knob on 0. The step opens with it on 5, and that's what its text and sound are about."""
    page.goto(site + "learn.html?lesson=guitar-knobs", wait_until="domcontentloaded")
    page.click("#s-tone")
    knob, now = page.input_value("#c-TONE"), page.inner_text("#now")
    assert "At 5," in now
    unmoved = lambda: page.input_value("#c-TONE") == knob and page.inner_text("#now") == now
    open_question(page, "tone")
    asked = page.locator(".predict > p").nth(1).inner_text()
    assert unmoved()
    page.fill("#guess", "1 Hz")
    page.click("#answer button")
    page.click("#reveal")
    assert "610 Hz" in page.inner_text("#reply") and unmoved()
    page.fill("#c-TONE", "1000")
    page.dispatch_event("#c-TONE", "input")
    assert "At 10," in page.inner_text("#now")
    page.click("#s-pickup")
    page.click("#s-tone")
    assert page.locator(".predict > p").nth(1).inner_text() == asked and "610 Hz" in page.inner_text("#reply")
    page.locator("details.deeper:has(.predict) summary").click()  # shut it again
    assert not page.is_visible(".predict") and unmoved()


def test_the_answer_box_suggests_an_answer_in_volts(page, site):
    page.goto(site + "learn.html?lesson=power", wait_until="domcontentloaded")
    page.wait_for_selector("#guess", state="attached")
    assert page.get_attribute("#guess", "placeholder") == "e.g. 1.5 V"


def test_the_maths_is_folded_away_until_you_open_it(page, site):
    page.goto(site + "learn.html?lesson=guitar-knobs", wait_until="domcontentloaded")
    page.wait_for_selector("details.deeper")
    assert not page.is_visible(".predict") and not page.is_visible(".deep-body")
    assert page.locator("[data-depth]").count() == 0
    page.locator("details.deeper:has(.predict) summary").click()
    assert page.is_visible(".predict") and page.is_visible(".sources")


def test_course_map_remembers_what_you_finished(page, site):
    page.goto(site + "learn.html?lesson=guitar-knobs", wait_until="domcontentloaded")
    page.click("#s-design")
    page.goto(site + "course.html", wait_until="domcontentloaded")
    page.wait_for_selector(".stop")
    assert page.locator(".stop").first.locator(".tick.on").count() == 1
    assert page.locator("a.go", has_text="Go again").count() == 1


def test_front_page_tone_knob_plays_and_links_work(page, site):
    """The splash page's live tone knob makes sound at both ends, and every link on the page resolves."""
    errors = []
    page.on("console", lambda m: m.type == "error" and "Failed to load resource" not in m.text and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", lambda r: r.status >= 400 and not r.url.endswith("favicon.ico") and errors.append(f"{r.status} {r.url}"))
    page.goto(site, wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#now').textContent.includes('sparkle')")
    page.click("#play")
    hear(page, "front page, tone on 10")
    page.fill("#tone", "0")
    page.dispatch_event("#tone", "input")
    assert "woman tone" in page.inner_text("#now")
    hear(page, "front page, tone on 0")
    for href in set(page.eval_on_selector_all("a[href]", "as => as.map(a => a.getAttribute('href'))")):
        if not href.startswith("http"):
            assert page.request.get(site + href.split("?")[0]).ok, href
    assert not errors, errors[:3]


def test_the_front_page_lists_the_whole_course_and_every_tool(page, site):
    from engine import lesson as lessons
    page.goto(site, wait_until="domcontentloaded")
    page.wait_for_selector("#modules h3")
    plan = lessons.course()
    assert page.locator("#modules h3").all_inner_texts() == [m["title"] for m in plan["modules"]]
    assert page.locator("#modules li").count() == len(plan["lessons"])
    linked = page.eval_on_selector_all("#modules li a", "as => as.map(a => a.getAttribute('href'))")
    assert linked == [l["href"] for l in plan["lessons"] if l.get("href")]
    for tool in ("editor.html", "amps.html", "overdrive.html", "course.html"):
        assert page.locator(f'main a.button[href="{tool}"]').count(), tool
    page.set_viewport_size({"width": 375, "height": 812})
    assert page.evaluate("[...document.querySelectorAll('main .box, main a, main h1')].every((e) => e.getBoundingClientRect().right <= 375)")


def test_signing_in_brings_your_progress_with_you(page, site):
    """The whole sign-in loop, with Cognito and the API played by the test: sign in with PKCE,
    pick up the account's progress, save the merged result back, and sign out."""
    import base64
    import hashlib
    import json
    from urllib.parse import parse_qs, urlparse

    def jwt(claims):
        part = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
        return f"{part({'alg': 'none'})}.{part(claims)}.x"

    flow, saved = {}, []
    page.route("**/config.json", lambda r: r.fulfill(json={"cognitoDomain": "auth.example.test", "clientId": "web"}))

    def authorize(route):
        q = {k: v[0] for k, v in parse_qs(urlparse(route.request.url).query).items()}
        assert q["code_challenge_method"] == "S256" and q["client_id"] == "web" and q["redirect_uri"] == site.rstrip("/") + "/signed-in.html"
        flow.update(q)
        route.fulfill(status=302, headers={"location": f"{q['redirect_uri']}?code=one-time&state={q['state']}"})

    def tokens(route):
        form = {k: v[0] for k, v in parse_qs(route.request.post_data).items()}
        if form["grant_type"] == "authorization_code":  # the verifier must hash to the challenge sent earlier
            digest = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).decode().rstrip("=")
            assert digest == flow["code_challenge"] and form["code"] == "one-time"
        route.fulfill(json={"access_token": jwt({"sub": "u1"}), "id_token": jwt({"sub": "u1", "email": "noah@example.com"}),
                            "refresh_token": "r1", "expires_in": 3600, "token_type": "Bearer"})

    def progress(route):
        assert route.request.headers["authorization"].startswith("Bearer ")
        if route.request.method == "PUT":
            saved.append(json.loads(route.request.post_data)["progress"])
            return route.fulfill(json={"saved": True})
        route.fulfill(json={"progress": {"depth": "player", "lessons": {"fuzz": {"player": True, "answered": {}}}}})

    revoked = []
    page.route("https://auth.example.test/oauth2/authorize?*", authorize)
    page.route("https://auth.example.test/oauth2/token", tokens)
    page.route("https://auth.example.test/oauth2/revoke", lambda r: (revoked.append(r.request.post_data), r.fulfill(status=200)))
    page.route("https://auth.example.test/logout?*", lambda r: r.fulfill(status=302, headers={"location": site}))
    page.route("**/api/progress", progress)

    page.goto(site + "learn.html?lesson=guitar-knobs", wait_until="domcontentloaded")
    page.click("#s-design")  # finishes lesson 1 in this browser
    page.goto(site + "course.html", wait_until="domcontentloaded")
    page.click("#account >> text=Sign in")
    page.wait_for_url("**/course.html")
    page.wait_for_selector("#account .who")
    assert page.inner_text("#account .who") == "noah@example.com"
    page.wait_for_function("document.querySelector('#kept').textContent.includes('with your account')")
    assert page.locator('.stop:has(a[href*="lesson=guitar-knobs"]) .tick.on').count() == 1  # finished in this browser
    assert page.locator('.stop:has(a[href*="lesson=fuzz"]) .tick.on').count() == 1  # finished on another device
    assert saved and saved[-1]["lessons"]["guitar-knobs"]["done"] and saved[-1]["lessons"]["fuzz"]["done"]
    assert "code=" not in page.url

    page.click("#account >> text=Sign out")
    page.wait_for_url(site)
    assert revoked and "token=r1" in revoked[0]
    page.wait_for_selector("#account >> text=Sign in")


def test_the_lesson_list_marks_where_you_are_and_takes_you_anywhere(page, site):
    """The sidebar on a wide screen: open beside the lesson, the lesson you're on marked in its open module, what
    you've finished ticked, and every lesson a click away. Shut, it stays shut."""
    page.set_viewport_size({"width": 1440, "height": 900})
    page.goto(site + "learn.html?lesson=guitar-knobs", wait_until="domcontentloaded")
    page.click("#s-design")  # finishes lesson 1
    page.goto(site + "learn.html?lesson=power-amp", wait_until="domcontentloaded")
    nav = page.locator("#coursenav")
    page.wait_for_selector("#coursenav [aria-current=page]")
    assert nav.is_visible() and page.get_attribute(".navtoggle", "aria-expanded") == "true"
    assert nav.locator("[aria-current=page]").inner_text().startswith("4")
    assert nav.locator("details[open]").count() == 1 and nav.locator("details[open]").get_attribute("data-module") == "3"
    assert "Soon" in nav.locator("details[data-module='3'] li.later").first.inner_text()  # not built yet: no link
    page.wait_for_function("parseFloat(getComputedStyle(document.body).paddingLeft) >= 300")  # beside, not over (once it has slid in)
    nav.locator("details[data-module='1'] summary").click()
    assert nav.locator("details[data-module='1'] a[href*='guitar-knobs'] .mark.done").count() == 1
    nav.locator("a[href*='lesson=fuzz']").click()
    page.wait_for_url("**lesson=fuzz")
    page.wait_for_selector("#coursenav [aria-current=page]")
    assert page.locator("#coursenav [aria-current=page]").get_attribute("href").endswith("lesson=fuzz")
    page.click(".navclose")
    page.wait_for_selector("#coursenav", state="hidden")  # once it has slid away
    page.reload(wait_until="domcontentloaded")
    assert page.get_attribute(".navtoggle", "aria-expanded") == "false" and not nav.is_visible()  # remembered
    page.click(".navtoggle")
    page.wait_for_selector("#coursenav", state="visible")


def test_the_lesson_list_slides_over_a_phone_and_gets_out_of_the_way(page, site):
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto(site + "learn.html?lesson=tone-stack", wait_until="domcontentloaded")
    nav = page.locator("#coursenav")
    assert not nav.is_visible()  # shut to start with, whatever a wide screen remembered
    page.click(".navtoggle")
    page.wait_for_selector("#coursenav [aria-current=page]")
    assert nav.is_visible() and page.is_visible(".navshade")
    page.keyboard.press("Escape")
    page.wait_for_selector("#coursenav", state="hidden")
    assert not page.is_visible(".navshade")
    page.click(".navtoggle")
    page.click(".navshade", position={"x": 370, "y": 400})
    page.wait_for_selector("#coursenav", state="hidden")


def test_a_lessons_last_step_leads_on_to_the_next_lesson(page, site):
    page.goto(site + "learn.html?lesson=triode-stage", wait_until="domcontentloaded")
    page.wait_for_selector("#steps button")
    page.locator("#steps button").last.click()
    page.wait_for_selector("#onward[data-next]")
    assert page.get_attribute("#onward", "href") == "learn.html?lesson=tone-stack"
    assert page.inner_text("#onward") == "Next lesson: The tone stack"
    assert page.locator("#panel a.button", has_text="Course map").count() == 1


def test_the_editor_keeps_its_room_until_you_open_the_lessons(page, site):
    page.set_viewport_size({"width": 1440, "height": 900})
    page.goto(site + "editor.html?repair=fuzz", wait_until="domcontentloaded")
    assert not page.is_visible("#coursenav")
    page.click(".navtoggle")
    page.wait_for_selector("#coursenav [aria-current=page]")
    assert "Fix the fuzz" in page.inner_text("#coursenav [aria-current=page]")


@pytest.mark.parametrize("path, area", [
    ("index.html", None), ("course.html", "Learn"), ("learn.html?lesson=fuzz", "Learn"), ("overdrive.html", "Learn"),
    ("tone.html", "Learn"), ("signed-in.html", None), ("editor.html", "Design"), ("editor.html?open=fuzz", "Design"),
    ("editor.html?repair=fuzz", "Learn"), ("editor.html?practice=clean-boost", "Learn"),
    ("amps.html", "Amp Bench"), ("amps.html?amp=tweed-5", "Amp Bench")])
def test_every_page_has_the_same_bar(page, site, path, area):
    page.goto(site + path, wait_until="domcontentloaded")
    assert page.locator(".sitebar nav a").all_inner_texts() == ["Learn", "Design", "Amp Bench"]
    assert page.locator(".sitebar nav [aria-current]").all_inner_texts() == ([area] if area else [])
    assert page.get_attribute(".sitebar .brand", "href") == "index.html"
    assert page.locator(".navtoggle").count() == ("lesson=" in path or "repair=" in path or "practice=" in path)
    page.set_viewport_size({"width": 375, "height": 812})
    page.reload(wait_until="domcontentloaded")
    tops = page.eval_on_selector_all(".sitebar nav a", "as => as.map(a => a.getBoundingClientRect()).map(r => [r.top, r.right <= 375])")
    assert len({t for t, _ in tops}) == 1 and all(fits for _, fits in tops)


@pytest.mark.parametrize("path", ["learn.html?lesson=fuzz", "overdrive.html", "tone.html"])
def test_on_a_phone_the_steps_are_one_row_that_follows_you(page, site, path):
    page.set_viewport_size({"width": 375, "height": 812})
    page.goto(site + path, wait_until="domcontentloaded")
    page.wait_for_selector("#steps button")
    assert page.evaluate("new Set([...document.querySelectorAll('#steps button')].map((b) => b.offsetTop)).size") == 1
    for i in range(page.locator("#steps button").count()):
        page.locator("#steps button").nth(i).dispatch_event("click")  # a real click would scroll the row itself
        page.wait_for_selector(f"#steps button[data-step='{i}'][aria-current]")
        box = page.locator("#steps [aria-current]").bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= 375
    assert page.evaluate("document.querySelector('#steps').scrollLeft") > 0
