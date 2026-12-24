/* Compare with my amp. The list comes from amps/index.json (circuits/amps.yaml). amps.html?amp=<id> shows
   one: its drawing with every measuring point numbered, what each should read, and boxes for what yours
   does read. site/diagnose.js does the working out, in a worker; this only shows it.
   Readings are kept in this browser, by amp: { wall, volts: { point: what was typed } }. */
{
const $ = (id) => document.getElementById(id), D = self.Diagnose, M = self.Meter, P = self.Parts, esc = self.Draw.esc;
const KEY = "brainongain.readings";
let amp, points = [], ready = null, tried = null, share = 0, failed = "", judged = null, typed = { wall: "", volts: {} }, key = 0, timer = null, worker = null;

// ---------- what was typed ----------
const store = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
function keep() { try { localStorage.setItem(KEY, JSON.stringify({ ...store(), [amp.id]: typed })); } catch { /* storage off: they last until the page closes */ } }
function number(text) { // "163", "163.5 V", "−48", "1,5", "850 mV". NaN if it isn't one, null if empty
  const s = String(text ?? "").trim().replace(/[−–]/g, "-").replace(/^([-+]?\d+),(\d{1,2})(?!\d)/, "$1.$2").replace(/(\d),(?=\d{3})/g, "$1");
  if (!s) return null;
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+))\s*(mv|v)?(?:\s*dc)?$/i.exec(s);
  return m ? +m[1] * (/^mv$/i.test(m[2] || "") ? 1e-3 : 1) : NaN;
}
const readings = () => Object.fromEntries(points.map((p) => [p.id, number(typed.volts[p.id])]).filter(([, v]) => Number.isFinite(v)));
const mains = () => Object.values(amp.circuit.parts).find((p) => p.kind === "mains");
const supply = () => mains() || Object.values(amp.circuit.parts).find((p) => p.kind === "battery");
function wall() { const v = number(typed.wall), at = supply().value; return Number.isFinite(v) && v >= at * 0.5 && v <= at * 2.2 ? v : at; }

// ---------- the list ----------
function card(a) {
  return `<a class="card box" href="amps.html?amp=${encodeURIComponent(a.id)}"><b>${esc(a.name)}</b><span class="small">${esc(a.era)}</span>
    <span>${a.tubes ? `<span class="small">Tubes</span> ${esc(a.tubes.join(", "))}<br>` : ""}<span class="small">Knobs</span> ${esc(a.knobs)}</span><span class="small">${esc(a.spot)}</span></a>`;
}

// ---------- the drawing ----------
function valueText(pid) {
  const p = amp.circuit.parts[pid];
  if (p.stand_in && p.kind === "resistor" && (p.value <= 1 || p.value >= 1e9)) return ""; // a switch or a cord, not a resistor
  if (["resistor", "capacitor", "pot"].includes(p.kind)) return P.show(p.kind, p.value);
  if (["triode", "pentode", "rectifier", "transformer"].includes(p.kind)) return p.model.name;
  if (p.kind === "source" || p.kind === "mains") return `${+p.value.toPrecision(3)} V`.replace("-", "−");
  return "";
}
function drawCircuit() {
  const d = amp.drawing, [W, H] = d.size, svg = $("circuit"), hot = new Set((judged?.faults || []).map((f) => f.part));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.style.minWidth = `${Math.round(W * 0.62)}px`; // big amps pan sideways rather than shrink past reading
  const marks = points.map((p, i) => {
    if (!p.at) return "";
    const state = judged?.points[p.id], [x, y] = p.at;
    return `<a href="#v-${i}" class="mark ${state || ""}" data-point="${i}" aria-label="Point ${i + 1}, ${esc(p.name)}"><circle cx="${x}" cy="${y}" r="12"/><text x="${x}" y="${y + 4.5}" text-anchor="middle" font-size="13">${i + 1}</text></a>`;
  }).join("");
  svg.innerHTML = self.Draw.circuit(d, amp.circuit.parts, { hot, valueText }) + marks;
}

// ---------- the table ----------
const volts = (v) => { // to the figures worth trusting: 384 V, 20.7 V, 1.42 V
  const a = Math.abs(v), text = a < 0.0005 ? "0 V" : a < 0.1 ? M.show("volts", v) : a >= 100 ? `${v.toFixed(0)} V` : a >= 10 ? `${v.toFixed(1)} V` : `${v.toFixed(2)} V`;
  return text.replace("-", "−");
};
const plain = (v) => v.toFixed(Math.abs(v) >= 10 ? 0 : 1).replace("-", "−").replace(/^−(0(\.0)?)$/, "$1");
const STATE = { ok: "✓ In range", high: "▲ High", low: "▼ Low" };
function chart() { // built once per amp, so typing never loses its place; refresh() fills in the rest
  let h = `<table class="readings volts"><thead><tr><th scope="col">Point</th><th scope="col">Should read</th><th scope="col">Yours</th></tr></thead>`, group = "";
  points.forEach((p, i) => {
    if (p.group !== group) h += `${group ? "</tbody>" : ""}<tbody><tr class="grouprow"><th colspan="3" scope="rowgroup">${esc(group = p.group)}</th></tr>`;
    h += `<tr id="row-${i}"><td><span class="n">${i + 1}</span> <b>${esc(p.name)}</b>${p.pin ? ` <span class="small">${esc(p.pin)}</span>` : ""}${p.also.length ? `<br><span class="small">Same point: ${esc(p.also.join(", "))}</span>` : ""}</td>
      <td id="should-${i}">…</td>
      <td><input id="v-${i}" data-reading="${esc(p.id)}" inputmode="text" autocomplete="off" aria-label="Your reading at ${esc(p.name)}, in volts" aria-describedby="state-${i}" value="${esc(typed.volts[p.id] ?? "")}"><span id="state-${i}" class="state"></span></td></tr>`;
  });
  $("chart").innerHTML = h + "</tbody></table>";
}

// ---------- the answer ----------
const partName = (pid) => { const p = amp.circuit.parts[pid]; return p.kind === "mains" ? "Power" : `${pid}, ${p.name.replace(/ \(.*\)$/, "").replace(/^./, (c) => (/^[A-Z][a-z]/.test(p.name) ? c.toLowerCase() : c))}`; };
const WINDING = { primary: "its primary winding", high1: "one half of its high-voltage winding", high2: "one half of its high-voltage winding", plate1: "one half of its primary winding", plate2: "the other half of its primary winding", choke: "its winding" };
function what(f) { // what's wrong with it, and how to check
  const p = amp.circuit.parts[f.part], k = p.kind, off = mains() ? "With the power off and the capacitors discharged" : "With the battery out";
  if (f.fault === "off") return [mains() ? "Nothing is reaching the circuit." : "The battery is flat or disconnected.", mains() ? "Check the fuse, the power switch and the standby switch. If a new fuse blows, something is shorted: don't keep replacing it." : "Check the battery and its clip."];
  if (f.fault === "value") return [`It has drifted high: about ${P.show(k, +f.value.toPrecision(1))} instead of ${P.show(k, p.value)}.`, `${off}, lift one leg and measure it.`];
  if (f.fault === "leaky") return ["It's letting DC through.", `${off}, lift the end away from the higher voltage. Power up again and measure DC on that loose end: a good one settles to nearly nothing.`];
  if (f.fault === "short") return ["It's shorted.", `${off}, measure across it. Near 0 Ω is a short.`];
  if (f.fault === "weak") return [`It's passing only about ${Math.round(f.value * 100)}% of the current it should.`, "Swap in a tube you know is good and measure again."];
  if (f.fault === "low") return k === "battery" ? [`It's down to about ${volts(f.value)}.`, "Fit a fresh one."] : [Math.abs(f.value) < 0.1 ? "It's missing." : `It's down to about ${volts(f.value)}.`, mains() && p.value < 0 ? "Switch off now: without enough bias the power tubes overheat. Then check the bias supply's diode, capacitors and resistors." : "Check the parts that make it."];
  if (k === "triode" || k === "pentode") return ["It isn't conducting.", "Look for its heater glowing, clean its socket, and swap in a tube you know is good."];
  if (k === "rectifier") return ["It isn't conducting.", "Look for its heater glowing, then swap in one you know is good."];
  if (k === "transformer") return [`There's a break in ${WINDING[f.winding] || "a winding"}.`, `${off}, measure the winding's resistance. OL means it's broken.`];
  if (k === "capacitor") return ["It has gone open: dried out, or a broken connection.", `${off}, check its joints, then fit a new one.`];
  if (k === "resistor" || k === "pot") return ["It's open: burnt out, cracked, or a bad joint.", `${off}, lift one leg and measure it. OL means it's open.`];
  return ["It isn't conducting.", `${off}, check its joints, then swap it for a new one.`];
}
// Fixed-bias power tubes that have lost most of their negative grid voltage overheat within minutes, whatever the cause.
function biasLost() {
  const got = readings();
  return !!mains() && !!ready && ready.points.some((p) => p.volts < -10 && p.id in got && got[p.id] > p.volts * 0.6);
}
function verdict() {
  const el = $("verdict"), n = Object.keys(readings()).length;
  let h = "", stop = biasLost() ? `<p class="stop-now"><b>Switch the amp off now.</b> The power tubes have lost most of their bias, so they'll be drawing far too much current and overheating. (If you just left off the minus sign, add it.)</p>` : "";
  if (failed) h = `<h2>The voltages couldn't be worked out</h2><p>Reload the page to try again.</p>`;
  else if (!n) h = `<h2>Type in what your meter reads</h2><p>Start with the power supply: if that's wrong, everything after it will be too.</p>`;
  else if (!ready || !tried) h = `<h2>Trying every fault…</h2><p>${Math.round(share * 100)}% done</p>`;
  else {
    const j = judged, wrong = Object.values(j.points).filter((s) => s !== "ok").length, count = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
    if (j.verdict === "good") h = `<h2 class="ok">✓ ${n === 1 ? "Your reading is" : `All ${n} readings are`} in range</h2><p>${n < points.length ? "Nothing's wrong at the points you've measured. " : ""}Some faults don't show up in resting voltages: a weak or open coupling capacitor, a bad speaker or jack, hum from tired filter capacitors.</p>`;
    else if (j.verdict === "near") h = `<h2>${count(wrong, "reading")} just outside the range</h2><p>That's still within what parts, tubes and transformers vary by. No fault stands out.</p>`;
    else if (j.verdict === "fault") {
      h = `<h2>${j.faults.length === 1 ? "One part would explain this" : `${j.faults.length} parts could explain this`}</h2><ol class="faults">` + j.faults.map((f) => {
        const [is, check] = what(f);
        return `<li><b>${esc(partName(f.part))}</b><br>${esc(is)} <span class="small">Fits ${f.fits} of ${count(f.of, "reading")}.</span><br><span class="small">${esc(check)}</span></li>`;
      }).join("") + `</ol>`;
      if (j.next) {
        const i = points.findIndex((p) => p.id === j.next.id);
        h += `<p class="ticket">Measure next: <button class="link" data-goto="${i}">point ${i + 1}, ${esc(points[i].name)}</button>. ${j.next.reads.map(([pid, v]) => `If it's ${esc(pid === "WALL" ? "the power" : pid)}, expect about ${volts(v)}.`).join(" ")}</p>`;
      } else if (j.faults.length > 1) h += `<p class="small">No other point here would tell them apart. Check them in this order.</p>`;
    } else h = `<h2>${wrong ? `${count(wrong, "reading")} out of range` : "These readings don't fit together"}, and no single fault explains ${wrong === 1 ? "it" : "them"}</h2><p>Measure ${n < 4 ? "a few more points" : "again to be sure"}, and check your amp's part values against the drawing. It may be a different version, have been modified, or have two faults.</p>` +
        (j.faults.length ? `<p class="small">Closest: ${j.faults.map((f) => esc(partName(f.part))).join("; ")}.</p>` : "");
  }
  h = stop + h;
  if (el.innerHTML !== h) el.innerHTML = h;
}

function refresh() {
  judged = ready && tried ? D.judge(ready, tried, readings()) : null;
  points.forEach((p, i) => {
    const q = ready?.points[i], text = typed.volts[p.id], v = number(text), state = $(`state-${i}`), row = $(`row-${i}`);
    if (q) $(`should-${i}`).innerHTML = `<b>${volts(q.volts)}</b><br><span class="small">${plain(q.low)} to ${plain(q.high)}${q.loaded ? ", with the meter's pull" : ""}</span>`;
    const s = Number.isNaN(v) ? "bad" : v === null || !q ? "" : v < q.low ? "low" : v > q.high ? "high" : "ok";
    state.textContent = s === "bad" ? "Not a voltage" : STATE[s] || "";
    row.className = s;
    $(`v-${i}`).setAttribute("aria-invalid", s === "bad");
    if (judged && s && s !== "bad") judged.points[p.id] = s;
  });
  verdict(); drawCircuit();
}
function work() { // after opening an amp, or changing the wall voltage
  ready = tried = null; failed = ""; share = 0; key++;
  worker?.terminate();
  worker = new Worker("amps-worker.js");
  worker.onerror = () => { failed = "worker"; refresh(); };
  worker.onmessage = ({ data: m }) => {
    if (m.key !== key) return;
    if (m.failed) failed = m.failed;
    if (m.ready) ready = m.ready;
    if (m.share) { share = m.share; return verdict(); }
    if (m.tried) tried = m.tried;
    refresh();
  };
  worker.postMessage({ key, doc: amp.circuit, points, wall: wall() });
  refresh();
}

// ---------- events ----------
document.addEventListener("input", (e) => {
  if (e.target.dataset.reading) { typed.volts[e.target.dataset.reading] = e.target.value; keep(); clearTimeout(timer); timer = setTimeout(refresh, 250); }
  else if (e.target.id === "wall") { typed.wall = e.target.value; keep(); clearTimeout(timer); timer = setTimeout(work, 500); }
});
function goTo(i) { const box = $(`v-${i}`); box.focus({ preventScroll: true }); box.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }
document.addEventListener("click", (e) => {
  const at = e.target.closest("[data-point],[data-goto]");
  if (at) { e.preventDefault(); return goTo(at.dataset.point ?? at.dataset.goto); }
  if (e.target.id === "print") print();
  if (e.target.id === "clear") {
    if (Object.values(typed.volts).some((v) => v.trim()) && !confirm("Clear every reading you've typed for this one?")) return;
    typed.volts = {}; keep(); chart(); refresh();
  }
});

// ---------- start ----------
(async () => {
  const get = (path) => fetch(path).then((r) => (r.ok ? r.json() : Promise.reject(Error(r.status))));
  const id = new URLSearchParams(location.search).get("amp");
  try {
    const list = await get("amps/index.json"), known = [...list.amps, ...list.pedals].some((a) => a.id === id);
    if (!known) {
      $("amps").innerHTML = list.amps.map(card).join(""); $("pedals").innerHTML = list.pedals.map(card).join("");
      $("list").hidden = false;
      return;
    }
    amp = await get(`amps/${encodeURIComponent(id)}.json`);
  } catch {
    $("list").hidden = false; $("amps").innerHTML = "<p>The list couldn't load. Check your connection and reload the page.</p>";
    return;
  }
  document.title = `${amp.name} · Compare with my amp`;
  $("where").innerHTML = `<a href="amps.html">All amps and pedals</a> · <a href="learn.html?lesson=${encodeURIComponent(amp.lesson)}">The lesson on this circuit</a> · <a href="editor.html">Draw your own circuit</a>`;
  $("name").textContent = amp.name; $("spot").textContent = amp.spot;
  $("note").textContent = amp.note || ""; $("skipped").textContent = amp.skipped || "";
  $("danger").hidden = !mains(); $("ground").textContent = mains() ? "the chassis" : "ground";
  $("walllabel").textContent = mains() ? "Wall voltage, AC" : "Supply voltage";
  $("wall").placeholder = `${supply().value} if you haven't measured it`;
  points = D.points(amp.circuit, amp.drawing, amp.skip);
  const had = store()[amp.id];
  if (had && typeof had === "object") typed = { wall: String(had.wall ?? ""), volts: Object.fromEntries(Object.entries(had.volts || {}).map(([k, v]) => [k, String(v)])) };
  $("wall").value = typed.wall;
  $("bench").hidden = false;
  chart(); work();
})();
}
