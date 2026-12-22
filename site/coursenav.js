/* The lesson list: a sidebar with every module and lesson in the course (lessons/course.json), the one you're on
   marked, and how far you've got with each. On a wide screen it sits beside the page and stays open or shut as you
   left it; on a narrow one it slides over the page and shuts again when you pick a lesson.
   CourseNav.mount(el, opts) puts its button at the start of el (the page's brand line). CourseNav.status(stop, progress)
   is also the course map's. CourseNav.after() is the next lesson that's ready, once the course has loaded. */
(function (root) {
  const KEY = "brainongain.nav", WIDE = "(min-width: 1280px)";
  const P = () => root.Progress;
  let plan = null, nav, toggle, shade;
  const ready = fetch("lessons/course.json").then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((c) => (plan = c));

  // How far you are with one stop: { done, started, ticks } (ticks: the HTML the course map shows beside its button).
  function status(l, p) {
    if (l.repair) {
      const r = p.lessons["repair:" + l.repair] || {}, fixed = Object.keys(r.answered || {}).length;
      const tick = r.done ? `<span class="tick on">✓ All ${l.faults} fixed</span>` : fixed ? `<span class="tick">${fixed} of ${l.faults} fixed</span>` : "";
      return { done: !!r.done, started: fixed > 0, ticks: tick };
    }
    if (l.practice) {
      const r = p.lessons["practice:" + l.practice] || {}, did = Object.keys(r.answered || {}).length;
      const tick = r.done ? `<span class="tick on">✓ All ${l.tasks} measured</span>` : did ? `<span class="tick">${did} of ${l.tasks} measured</span>` : "";
      return { done: !!r.done, started: did > 0, ticks: tick };
    }
    if (!l.lesson) return { done: false, started: false, ticks: "" };
    const done = p.lessons[l.lesson] || {}, depths = l.engineer_only ? ["engineer"] : ["player", "engineer"];
    const ticks = depths.map((d) => `<span class="tick${done[d] ? " on" : ""}" title="${d === "player" ? "Player" : "Engineer"} depth ${done[d] ? "done" : "not done yet"}">${done[d] ? "✓" : ""} ${d === "player" ? "Player" : "Engineer"}</span>`).join("");
    const started = Object.keys(done.answered || {}).length > 0;
    return { done: depths.some((d) => done[d]), started: started || depths.some((d) => done[d]), ticks };
  }

  // Is this stop the page we're on? Its link's page, and every setting in its link, must match.
  function here(href) {
    if (!href) return false;
    const a = new URL(href, location.href), now = new URLSearchParams(location.search);
    if (a.pathname !== location.pathname) return false;
    const want = [...a.searchParams];
    return want.length ? want.every(([k, v]) => now.get(k) === v) : !["lesson", "practice", "repair"].some((k) => now.has(k));
  }
  const stops = () => (plan ? plan.modules.flatMap((m) => m.lessons) : []);
  function after() {
    const all = stops(), i = all.findIndex((l) => here(l.href));
    return i < 0 ? null : all.slice(i + 1).find((l) => l.href) || null;
  }

  const wide = () => root.matchMedia(WIDE).matches;
  const remembered = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  function setOpen(open, keep) {
    document.body.classList.toggle("navopen", open);
    toggle.setAttribute("aria-expanded", open);
    shade.hidden = !open || wide();
    if (keep && wide()) try { localStorage.setItem(KEY, open ? "open" : "shut"); } catch { /* private browsing */ }
    if (open && !wide()) (nav.querySelector("[aria-current]") || nav.querySelector("a, button"))?.focus();
  }

  function draw() {
    if (!plan || !nav) return;
    const p = P() ? P().read() : { lessons: {} };
    const mine = plan.modules.findIndex((m) => m.lessons.some((l) => here(l.href)));
    nav.querySelector(".navlist").innerHTML = plan.modules.map((m, i) => {
      const built = m.lessons.filter((l) => l.lesson || l.repair || l.practice), done = built.filter((l) => status(l, p).done).length;
      const items = m.lessons.map((l) => {
        const s = status(l, p), mark = s.done ? `<span class="mark done" title="Done">✓</span>` : s.started ? `<span class="mark started" title="Started">•</span>` : `<span class="mark"></span>`;
        const inner = `<span class="n">${l.number}</span><span class="t">${l.title}${l.kind === "analysis" ? ` <small>Engineer</small>` : ""}</span>`;
        return l.href ? `<li><a href="${l.href}"${here(l.href) ? ' aria-current="page"' : ""}>${inner}${mark}</a></li>`
                      : `<li class="later" title="Coming soon">${inner}<span class="mark"><small>Soon</small></span></li>`;
      }).join("");
      const open = mine < 0 ? i === 0 : i === mine;
      return `<details data-module="${m.number}"${open ? " open" : ""}><summary><span><small>Module ${m.number}</small>${m.title}</span>` +
             `<small class="count">${built.length ? `${done}/${built.length}` : "Soon"}</small></summary><ol>${items}</ol></details>`;
    }).join("");
  }

  // opts.shut: start shut on a wide screen unless they've opened it before (the editor, which wants the room).
  function mount(where, opts = {}) {
    toggle = document.createElement("button");
    toggle.className = "navtoggle";
    toggle.setAttribute("aria-controls", "coursenav");
    toggle.innerHTML = `<span aria-hidden="true">☰</span> Lessons`;
    where.prepend(toggle);
    nav = document.createElement("nav");
    nav.id = "coursenav";
    nav.className = "coursenav";
    nav.setAttribute("aria-label", "Lessons");
    nav.innerHTML = `<div class="navtop"><a href="course.html">Course map</a><button class="navclose" aria-label="Hide the lessons">×</button></div><div class="navlist"><p>Loading the lessons…</p></div>`;
    shade = document.createElement("div");
    shade.className = "navshade";
    document.body.append(nav, shade);
    toggle.addEventListener("click", () => setOpen(!document.body.classList.contains("navopen"), true));
    nav.querySelector(".navclose").addEventListener("click", () => { setOpen(false, true); toggle.focus(); });
    shade.addEventListener("click", () => setOpen(false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !wide() && document.body.classList.contains("navopen")) { setOpen(false); toggle.focus(); } });
    const start = () => wide() && (opts.shut ? remembered() === "open" : remembered() !== "shut");
    root.matchMedia(WIDE).addEventListener("change", () => setOpen(start()));
    root.addEventListener("progress-changed", draw);
    setOpen(start());
    void document.body.offsetWidth; // settle the layout as it opens, or the first frame slides the whole page across
    requestAnimationFrame(() => document.body.classList.add("navready")); // slide only once it's in place
    ready.then(draw, () => { nav.querySelector(".navlist").innerHTML = `<p>The lessons couldn't load. The <a href="course.html">course map</a> has them all.</p>`; });
  }

  root.CourseNav = { mount, status, after, ready, refresh: draw };
})(typeof self !== "undefined" ? self : this);
