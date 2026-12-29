# Your Brain on Gain

**[Try it live](https://brainongain.com)**

[![Swapping the diodes for LEDs makes the clipped wave taller](docs/site.png)](https://brainongain.com)

Learn how guitar pedals work by hearing real circuits. Turn a part's knob, hear a
real riff change, and see why. A course of guitar circuits in plain words, written for
people who have never seen a schematic. The formulas and the reasoning are folded away under
"Dig deeper", with numbers to work out yourself that the simulator checks.

The browser solves the circuit itself, so any part value works. Automated tests
hold that solver to ngspice, a standard circuit simulator. The original
pre-rendered comparison page is still there at `/quick.html`.

| Folder | Holds |
|---|---|
| `circuits/` | One folder per circuit, with its lesson (`lesson.yaml`) if it has one. The course plan is `course.yaml`, in four modules: how pedals work, bench work, amplifiers, and classic amps taken apart one at a time. New circuits are a `circuit.yaml` (see below). The original overdrive is still `stage.cir` and `lesson.json`, with models in `parts.lib` |
| `api/` | The API behind `/api`: one Lambda function (`handler.py`), the database's tables (`migrations/`) and the tool that applies them (`migrate.py`) |
| `engine/` | Reads circuit files, runs ngspice, matches loudness |
| `samples/` | Dry guitar recordings and their credits |
| `site/` | The circuit solver (`circuit.js`), the multimeter (`meter.js`) and sound handling (`sound.js`) shared by every page. The front page is `index.html`, with a live tone knob (`splash.js`, solving `circuits/tone-knob`) and every module and lesson, filled in from the course plan (`splash-course.js`). Lessons run on `learn.html` (`learn.js`, with formulas in `lessonkit.js`); the map is `course.html`, and every lesson page, the repair benches included, has the course's lesson list in a sidebar you can hide (`coursenav.js`). The guided builder, `overdrive.html`: what it says (`lesson.js`), how its settings map onto the circuit file (`pedal.js`), and the interface (`app.js`, sound in `worker.js`). `tone.html` opens up the tone knob. The circuit editor is `editor.html` (`editor.js`; an amp's voltages in `editor-worker.js`, with `editor-solve.js`). Lessons and the editor render sound on several cores (`pool.js`, whose workers are `learn-worker.js`), and play it with `player.js` and `player-worklet.js` through a speaker cabinet (`cabinets.js`). Comparing a real amp with a working one is `amps.html` (`amps.js`, worked out by `diagnose.js` in `amps-worker.js`). Shared by lessons and the editor: drawing a schematic (`draw.js`), what a drawing connects (`schematic.js`), and the parts catalog and parts lists (`parts.js`). `quick.html` is the original page. Every page starts with the same bar (Learn, Design, Amp Bench), which `build.py` writes in place of `<!--BAR:area-->`, and ends with the same copyright line (`<!--COPYRIGHT-->`) |
| `site/style.css` | The look of every page. The palette is the list of variables at the top, and the drawings in the scripts use it too, so a color changes in one place. Blue is for what you press and for your own setting, black for what is chosen, and dashed red for what you compare with. `tests/test_palette.py` checks the contrast |
| `kernel/` | The solver's per-step loop in C (`kernel.c`), compiled to WebAssembly by `build.sh` into `site/kernel-wasm.js`. See below |
| `tests/` | The quality gate, and the reference sound it compares against |
| `infra/` | Terraform: private S3 bucket, CloudFront, GitHub deploy role |
| `dist/` | The finished site. Generated, never committed |

## Real parts only

`circuits/catalog.yaml` lists what you can actually buy: resistors in E24 values, ceramic, film
and electrolytic capacitors in their usual series, stock pot values with A, B and C tapers, and
diodes, transistors and op amps by part number, each tied to a simulation model. The editor
offers only these, and `engine/catalog.py` turns a circuit into a parts list (`site/parts.js` does
the same on the page, and a test holds the two to the same answer for every lesson).

Parts with three or more legs also say where each leg is on the real part: a `package` (TO-92,
8-pin DIP, the 9-pin and octal tube sockets, a pot) and the numbered pin for each circuit pin,
taken from the makers' datasheets, with a `pin_note` wherever makers disagree. Twin parts (a 4558,
a 12AX7) give a pin for each half, and a drawing picks its half with `unit: 2`. Tubes and op amps
show those numbers beside their leads, and tapping any such part, in a lesson or the editor,
shows the real part with each leg labelled (`site/pins.js`). Tube circuits get 630 V film
capacitors (`type: high voltage`), 500 V electrolytics (`type: high voltage electrolytic`), 2 W
resistors (`type: 2 W`, for supplies), and 500 V silver mica for small values (`type: silver mica`),
because a pedal's 63 V parts would fail there. A capacitor type can list the values it's made in
(`values:`) instead of a whole E series.

A test checks every course circuit against the catalog. Parts that aren't really parts (the
pickup, cables, the amp's input, switches modelled as 1 Ω or 1 GΩ) say what they stand for
with `stand_in:`, and are left off parts lists.

## The editor

`editor.html` is where you draw your own circuits, under Design in the bar at the top of every page. You draw a schematic from catalog parts, and the drawing is the
circuit: `site/schematic.js` works out what connects to what (wires join at their ends and at
T's, crossing wires don't, labels with the same text are one point), and the same solver as the
lessons plays it. It flags what a careful drafter would fix, places the junction dots itself, and
gives the parts list as a table and a CSV file.

### Amps run from the wall

Every amp in the course opens in the editor with its real supply, and the toolbar has the parts to draw your own: a wall
socket, power and output transformers, rectifier tubes and chokes, all from the catalog. (A lesson on a power supply alone
doesn't open: there's nothing to play.)

- **Voltages and the curve.** Switching an amp on takes up to a second or so of solving, so `site/editor-worker.js` does it
  off the page. Only the newest change waits its turn, an answer the drawing has moved on from is dropped, and the last
  one stays up meanwhile. Circuits on a battery take milliseconds, so the page still solves those itself, with the same
  code (`site/editor-solve.js`).
- **Knobs and values.** The solver gets the drawing as a circuit plus settings: knob positions, and resistor and
  capacitor values. Only new wiring or parts make a new circuit, so a knob with no current through it at rest shares
  the idle state already worked out, as in a lesson.
- **Sound.** The riff plays with the amp already on, in slices on several cores (`site/pool.js`, shared with the lessons).
  Slices only join up if the circuit settles, so the editor first asks whether it has an oscillator of its own
  (`restless` in `site/circuit.js`: a nudge, then is anything still swinging a second later?). An amp that has is played like
  the Valco's tremolo, and a pedal that has is played in one piece.
- **Step size.** A circuit you draw is stepped four times a sample. A course amp keeps the coarser step its lesson was
  checked at (`tuned` in the design) until it's rewired. `split` isn't used here, nor by the lesson page now: both solve the power amp whole.

The probe is a multimeter with its black lead on ground: touch any wire, pin or label to read the
DC voltage there (a test holds it to ngspice's operating point), how much bigger the guitar's
signal is there, and listen at that point the way a tech signal-traces an amp.

### The meter

`site/meter.js` is a multimeter for any circuit the solver can run, with no page of its own, so
anything built on the solver can use it. DC volts is measured with the power on and the black lead
on ground. Resistance, continuity and the diode test are measured with the power off (batteries,
references and the guitar out, op amps unpowered), the way a real meter does in circuit: it pushes
a small current, so parts in parallel change the reading and silicon junctions mostly don't.
`tests/test_meter.py` holds its readings to ngspice, measuring the same powered-off circuit built
independently in Python.

"Your multimeter" (`editor.html?practice=<name>`, tasks in `circuits/<name>/meter.yaml`) is meter
practice: each task is one measurement, done when the leads are on the right points on the right
setting, and `tests/test_practice.py` holds what each task says it reads to the meter. A task can carry
`deeper:` sections ([Dig deeper](#dig-deeper)), shown once it's done.

### The repair bench

`editor.html?repair=<name>` is a repair bench: the circuit from `circuits/<name>/repair.yaml` comes
in with one part secretly broken (`site/faults.js`: open, shorted, the wrong value fitted, or a
tired battery), while the drawing still shows it as good. You measure and listen, compare with
what a working one reads, and replace the part you think failed. Each fault states the readings
its explanation relies on, and `tests/test_repair.py` holds them to the simulator, along with
checking that every fault changes something a meter or a listener could find. A fault can carry
`deeper:` sections too, shown only once it's fixed, since they can name it.

Every course circuit opens in it from its lesson ("Open in the editor"), drawn exactly as there.
A design is plain JSON in the same drawing format the lessons use; it saves to your account
(`/api/designs`), to a file, or as a draft in the browser.

## Amp Bench

`amps.html` lists the amps and pedals in `circuits/amps.yaml`. Open one and it shows the voltage every tube pin and filter
capacitor should have; type in what your meter reads, and it names the parts that would explain the difference, and
the next point to measure if several would. Readings stay in the browser.

The catalog describes circuits without makers' names or model numbers: tubes, knobs, era. `engine/amps.py` exports each
one with its explanations left out, and refuses a catalog entry that names a maker. The page does link to the lesson on
the same circuit, which uses the real name. To add one, build its circuit and lesson, then describe it in `amps.yaml`.

`site/diagnose.js` does the working out:

- **Voltages.** Switching a wall-powered amp on from cold for each of a few hundred faults would take minutes. So the
  supply (transformer, rectifier, reservoir) is simulated alone at eight loads, and everything after it is solved at
  DC from that curve. It needs a tube rectifier. `tests/test_diagnose.py` holds it to the full simulation within 1%
  for working amps and 3% for broken ones.
- **Ranges.** The circuit is solved 80 more times with its parts, tubes and supply varied as real ones are. How the
  points move together counts too, so an amp that's a little high everywhere isn't called broken.
- **Faults.** Each part is broken in the ways parts fail (`site/faults.js`), and the results are scored against the
  readings. Faults that come in degrees (drift, leakage, wear) are filled in between the ones tried.

The test hides random faults in amps whose parts are all a little off, and checks the right part is listed and that
healthy amps aren't accused. Those amps come from the same models that judge them, so it says nothing about
how well the models match a real amp. That needs readings from real ones.

## Accounts

People sign in on Cognito's own pages (the authorization code flow with PKCE, so the site
never sees a password). Their progress and saved designs go through `/api`, which CloudFront
sends to API Gateway, which checks the sign-in token before the Lambda function runs.

The database is the shared Aurora cluster from
[aws-platform-lab](https://github.com/noahafenton/aws-platform-lab), which gives this app its
own database and login. This app finds both by name, and talks to its database through the
RDS Data API, so the function needs no network path to it.

Terraform makes the function once. After that, each merge to main brings the tables up to
date (`api/migrate.py`, one transaction per file in `api/migrations`), then ships the new code.

Without `config.json` filled in (it's `{}` when you build locally) accounts don't appear,
and everything else works as before. The API's tests start a real Postgres if one is
installed (`brew install postgresql`); they're skipped otherwise.

## Run it locally

Needs Python 3.12+, `ngspice`, `ffmpeg` and Node (on a Mac: `brew install ngspice ffmpeg node`).

The site test uses Google Chrome and is skipped if you don't have it.

    python3 -m venv .venv && source .venv/bin/activate
    pip install -r requirements.txt
    python3 -m pytest -q
    python3 build.py
    python3 -m http.server -d dist      # http://localhost:8000

To run the tests that don't need a browser side by side, which is much faster:

    python3 -m pytest -q -n 4 --dist worksteal --ignore=tests/test_{site,editor,repair,pins,practice,amps}.py

Run the browser tests one at a time (leave out `-n`). Each page uses every core, and several at once can time out.

## The quality gate

A pull request cannot pass unless:

1. the circuit's gain matches the hand-calculated formula within 1 dB,
2. its clipping matches a separate solver within 2%,
3. every part swap sounds the same as the saved reference within 1%,
4. the browser's solver matches ngspice within 3% at 13 settings, including
   extreme values and no clipping diodes,
5. every step of the site makes sound when a real browser clicks through it,
6. for every `circuit.yaml`, ngspice and the browser agree within 0.05 dB, including
   redesigned values, and every part says what it is and why it's there,
7. every number a lesson states is worked out from the circuit, and every question's
   textbook answer agrees with the simulated circuit within the margin the lesson allows,
   as does every figure a "Dig deeper" section checks, and every one cites its sources.

If you meant to change the sound, listen to it, then run
`python3 -m tests.update_reference` and commit the new reference.

Here it blocks a pull request that changed one capacitor from 47 to 56 nF:

![Sound tests failing after a capacitor change](docs/gate.png)

## First deploy

1. Create an empty GitHub repository and push this one to it.
2. Get the two numeric IDs GitHub puts in its login token:

       gh api repos/noahafenton/brain-on-gain --jq '.owner.id, .id'

3. Put them in `infra/terraform.tfvars` (ignored by git):

       github_owner_id = "..."
       github_repo_id  = "..."

4. Create the infrastructure:

       cd infra && terraform init && terraform plan && terraform apply

   Commit the `.terraform.lock.hcl` this creates.
5. In GitHub, under Settings > Secrets and variables > Actions > Variables, add
   `AWS_ROLE_ARN`, `SITE_BUCKET` and `DISTRIBUTION_ID` from the outputs.
6. Push to main. The site appears at the `site_url` output.

Infrastructure changes are applied by hand. The pipeline only checks them.

## Writing a lesson

A lesson is `circuits/<name>/lesson.yaml` beside its `circuit.yaml`, and `learn.html?lesson=<name>`
runs it. Each step has plain text plus a few instructions: parts to highlight, knobs to offer, what
to compare against. Everybody sees every step, so its text (`lead`, `now`, `try`, `after`) has to stand alone in
plain words. Formulas, theory and questions go in its `deeper:` sections (see Dig deeper below).

Numbers are never typed in. Anything in `{braces}` is worked out from the circuit:

    now: At {VOL|knob}, {share("VOL")|pct} of the track is below the wiper.

The formulas can use part names and `sqrt`, `pi`, `par()` (resistors side by side), `share()`,
`below()` and `above()` (a knob's track), plus measurements of the circuit: `gain(f)` and `ratio(f)`
(optionally at a named point, like `ratio(1000, "c")`), `dc("c")` (a point's voltage at rest),
`change(f)`, `swing()`, `peak()`, `peakgain()`, `dip(lo, hi)` (where the curve is lowest between two pitches, like a mid scoop), `corner()` and `bass()`. For a plain filter, `treblecut()` and
`basscut()` find where the curve is 3 dB below its highest point, at any pitch (`corner()` measures from 100 Hz, even when the cut starts above hearing, and `bass()` from 1 kHz, down to 30 Hz). `corner("x")` measures only the
part of the circuit after point x, and `corner("x", "y")` the part between x and y. See `site/lessonkit.js`.

A step (or a whole lesson) with `tone: 200`, or `tone: [200, 300]` for two notes, sends a steady tone
through the circuit and shows the wave and its harmonics instead of a frequency curve. Its formulas can
use `harmonic(n)`, `amp(n)`, `top()`, `level(f)` and `undertone()` (lessons 8 to 10 use them).

A circuit run from the wall shows a scope instead: the voltages at the points it names, over time from switching on.
`WALL.off: 1` in a step's settings pulls the plug a second in. A long scope can sample less often (`rate: 2400`, up to
six seconds' worth at the usual 24000), and `connect: {at: 2, parts: [RDIS]}` clips resistors on partway through, as
the safety lesson clips on its discharge tool: the run stops there and carries on from where everything was, so the
wall must be off by then. Its formulas can use `avg("x")`, `ripple("x")`, `high("x")`, `low("x")`, `when("x", t)` and
`fallen("x", v)` (when point x first falls below v volts). With a tone on the scope, `partial("x", n)` is the strength of its n-th harmonic at point x (the Champ
lesson uses it for a single-ended stage's second harmonic), and `partial("x", 0)` its average over whole cycles (the power amp
lesson reads its plates' average current that way). A resistor set to 1G or more is drawn as `out`: not there.

Settings can also swap a part's model, like `Q1.model: silicon-npn`, and a control with
`choices:` gives buttons that set several things at once (the fuzz lesson's germanium/silicon switch).

Quote a label YAML would read as something else: `["Off", { SBR: 1 }]`, or the loader refuses it.

A lesson can use another lesson's circuit with `circuit: <name>` (lesson 2 does).

### Dig deeper

A step can also carry `deeper:` sections, folded away under "Dig deeper", for anyone who wants the formulas, the
physics and the reasoning the original designers worked from. Put the simplest first. Each one names where it comes
from (`sources:`, keys into the lesson's own `sources:` list). One that explains something in our own words and cites
nothing says `sources: none`, and the page says so too. A section can state a table and textbook figures that the
tests hold to the simulated circuit:

    deeper:
      - title: The load line
        text: >
          A blank line starts a new paragraph.

          = Ip = (B+ − Vplate) ÷ RA        # a paragraph starting "= " is set as a formula
        table: { head: [Point, Reads], rows: [[V1a plate, '{dc("a1")|volts}']] }
        checks:
          - claim: plate("V1A", dc("a1") - dc("k1"), -dc("k1"))   # the textbook says
            sim: (dc("b3") - dc("a1")) / RA1                      # the circuit does
            agree: 0.02                                           # or the test fails
            set: { RNF: 1G }                                      # optional: a setting of its own
        sources: [rca-12ax7, rdh]

One section in a step can end with a question. The learner types an answer, the page marks it, and then it shows what
the simulated circuit does:

      - title: Why there's a peak
        text: The coil and the cable's capacitance trade energy back and forth, like a weight on a spring.
        question:
          ask: With {CABLE|farads} of cable, where should the peak be?
          answer: 1 / (2*pi*sqrt(PUL*(CABLE + PUC)))   # the textbook formula
          unit: hz
          check: peak()                                # what the simulated circuit does
          agree: 0.15                                  # the test fails if they differ by more
          explain: The formula gives {answer|hz}. The simulated guitar peaks at {check|hz}.
          set: { TONE: 1 }                             # optional: a setting of its own
        sources: none

A question is always about the step as it opens, plus its own `set:`, wherever the learner's knobs are: that's the
setting the tests check it at. So it never moves a knob, and its text has to say which setting it means.

Their formulas can also read a part's model: `D1.is` and `D1.n` (the fitted diode, swaps included), `U1.bandwidth_hz`,
`U1.slew_v_per_us`, `V1A.mu`, `OT.speaker.turns`; and a tube's own law: `plate("V1A", vpk, vgk)` (a pentode adds its
screen, `plate("V2", vpk, vg1k, vg2k)`), with its slopes `gm()` and `rp()` at that point, as a datasheet gives them.
`VT` is the thermal voltage, `ln()` and `exp()` are there for the diode law, and `sin()`, `cos()` and `acos()` (radians) for rectifier angles. The Tube Screamer and Champ lessons use them.

Meter tasks (`meter.yaml`) and faults (`repair.yaml`) take the same `deeper:` list, one under each task or fault, with
`sources:` at the end of the file. A whole bench can't have one: it would be on show before the fault is found. Their
formulas follow the bench's knobs, and can also use:

- the meter, with the power off, red lead first: `ohms("b", "gnd")` and `diode("b", "e")` (`Infinity` is OL);
- `loaded("b", 10e6)`: the DC volts at a point with that resistance from it to ground, as a real meter's own would be;
- `broken.` in front of any name or function, on a repair bench: the circuit with that fault still in it, as in
  `broken.dc("c")`, `broken.ratio(1000, "o1")` and `broken.RE`.

`engine/deeper.py` checks the sections, `site/deeper.js` shows them, and `tests/test_bench_deeper.py` holds the benches'
figures to the simulator with every knob at its starting place, all the way down and all the way up.

Add it to a module in `circuits/course.yaml` to put it on the map. Lessons are numbered by
their place in their module ("Module 1 · Lesson 7"), and a lesson.yaml's `number:` must match.

## Describing a circuit

Each circuit is one file, `circuits/<name>/circuit.yaml`, and everything else reads
from it: the lesson's drawing labels and explanations, the curve, the sound in the
browser (`site/circuit.js`) and the ngspice netlist (`engine/circuit.py`).

    R7:
      kind: resistor
      value: 1k
      pins: [in, a]
      name: Treble-cut resistor
      why: With C5, forms the fixed filter that turns down everything above about 720 Hz.

Parts can be resistors, capacitors, inductors (coils), pots (`pins: [end, wiper, end]`, a
`position`, and `taper: audio` for volume-style tracks), batteries, fixed sources, one input,
diodes, NPN and PNP transistors, and op amps (models in `circuits/models.yaml`).
Op amps include their speed limit, the point where they run out of battery, and the current they draw from it.

Transformers are windings on one core (`kind: transformer`, a `model` from `circuits/models.yaml`,
and two pins per winding, start then end, for the `windings` the circuit uses). Each winding is a
coil behind its resistance, and every pair is linked by the model's `coupling`, worked out from
the datasheet's leakage inductance where there is one: the same coupled coils ngspice runs
(`K` lines). The 1750H output transformer is all datasheet numbers (its coupling from the 13.54 mH primary leakage
Hammond lists). The 290DX and 290BX power transformers take their turns and resistances from Hammond's drawings, which
give the voltages with no load; their inductance and coupling are typical values, because Hammond doesn't publish
them. The wall socket is `kind: mains` (volts RMS, `freq` 60 unless it says; `<id>.off` switches it off that many
seconds in), and a circuit run from the wall needs no guitar input. Its lesson has nothing to hear (`listen: none`),
so each step shows a `scope` instead: the voltage at the points it names, over time from switching on, with text that
can quote a point's average, ripple and voltage at any moment (`site/lessonkit.js`). A scope can also watch a circuit
with a steady tone going in (`scope: {tone: 400}`), the way the power amp lesson shows crossover distortion and
clipping at the speaker.
`tests/test_transformers.py` holds both against ngspice, and a supply's ripple and sag against
the textbook.

Tubes are `triode` (`pins: {plate, grid, cathode}`) and `pentode` (`pins: {plate, screen, grid,
cathode}`), using Norman Koren's models: plate current, screen current, grid current when the
grid goes positive, and the capacitances between the electrodes. The models are for 12AX7, 12AT7,
12AU7, 6DJ8, 2A3, 300B, 6L6GC, EL34, 6550 and KT88, with values from Koren's corrected table.
The 6V6GT isn't in that table, so its values are fitted to the Tung-Sol datasheet: plate current
within 3% at the published operating points, plate resistance within 20%, and screen current within
26% (the screen is the weak point of Koren's pentode model).
The 12AY7, the tweed Deluxe's gentle first stage, isn't in it either: it's fitted to Tung-Sol's datasheet (3 mA at
250 V and -4 V, µ 44, 25k plate resistance), within 1%.
The Vox AC15's EL84 and EF86 are fitted the same way to Philips' figures (the EF86 also to the AC15's own stage,
which Vox measured at 90 V on the plate), and its EZ81 rectifier to the three typical supplies on JJ's datasheet.
`tests/test_tubes.py` checks every tube's plate curves, a 12AX7 preamp stage
(`circuits/triode-stage`) and an EL34 output stage against ngspice running the same equations.
Rectifiers are tubes too (`kind: rectifier`, `pins: {plate1, plate2, cathode}`): each plate passes current to the
cathode only, I = k V^ex, the vacuum diode's law, so the voltage the tube keeps for itself grows with the current and
the supply sags as the amp is pushed. The 5AR4 (GZ34) and 5Y3GT are fitted to their datasheet curves, within 5% and
2%, and swap in the same socket with `RECT.model: 5Y3GT`. `tests/test_rectifiers.py` holds both against their
curves and ngspice, and checks the 5Y3GT sags the supply tens of volts more than the 5AR4. Heaters aren't modelled: a tube in a circuit is always warm, and cold once the power is off.
A lesson can swap a tube for another of the same kind with `V1.model: 12AT7`, the way the
lesson on the 12AX7 stage swaps in a 12AT7 or 12AU7. A triode drawn with `flip: true` has its grid
on the right, as the second half of a phase inverter usually is.
A circuit too big to solve quickly can name the points where one stage hands its signal to the next
(`split: [xa, xb]`, the power amp's phase inverter outputs). The lesson page then solves it a block at
a time and keeps each block's result, so turning a knob re-solves only the blocks after it: the power
amp's bias re-solves the power tubes but not the phase inverter. Each block is everything joined
without passing through a cut point, ground or a fixed supply. Each later block is driven at its cut
points by the voltages the earlier block worked out there, and the earlier block keeps a copy of the
loads at those points, including the next tubes' grids (with their stoppers), which draw current when
driven positive. A supply that only sets the DC level at a cut point (the bias) doesn't make the earlier
block run again. `tests/test_blocks.py` holds every split circuit against the same circuit solved all
at once, at every setting its lesson uses (within 0.5%; the power amp is within 0.12%).
A circuit can also ask to be stepped fewer times per sample than the usual four (`oversample: 2` or `3`), which is
proportionally faster. Tubes and transformers round off their peaks, so there's little far above hearing to fold back:
the power amp steps twice per sample and the whole amp three times. `tests/test_blocks.py` holds each choice against
stepping eight times per sample, at every setting its lesson uses (within 0.5%; both amps are within 0.15%).

The lesson page renders a riff in slices on several cores at once (`slices` in `site/sound.js`). Each slice starts
half a second early from the same input, so every capacitor has settled into the state it would be in had the riff
played straight through. `tests/test_blocks.py` checks every lesson's riff, seams included. An amp with an oscillator of
its own (the tremolo in `circuits/valco-15`) never settles, so its circuit says `free_running: true`: each slice then
first idles the amp, with no signal and coarse steps, up to its place in the riff (`later` in `site/circuit.js`), so the
tremolo keeps time across the seams.

Every ngspice run adds a 10^12 ohm leak from each point to ground (`rshunt` in `engine/sim.py`), as every real board
has. Without it, a point joined to the rest only through capacitors (the whole amp's channel mixer) has no DC level,
and ngspice's fallback resting state is wrong. Circuit files refuse a part name given twice: plain YAML keeps the
last one silently.

An amp run from the wall (the whole amp: power transformer, rectifier tube, choke and four filter stages)
starts out switched off, so the page plays and measures it from its idle state: the amp run with no signal
until its supply and stages settle (`idle` in `site/circuit.js`), six seconds from cold, then four more for each
setting that can move its resting state. A knob with no current through it at rest, like a tone control or the
volume, shares the idle state already worked out. Its frequency curves, resting voltages and scopes with a tone
going in all start from there; a scope with no tone still watches it switch on, as in the power supply lesson.
`tests/test_supply.py` checks the idle state is the amp at rest, that the supply lands where Fender marks it, and
that it sags further with a 5Y3GT. The 290BX power transformer's turns and resistances and the 194A choke's 167
ohms are from Hammond's drawings. (Hammond's part listing says 1500 ohms for the choke, which can't be right: Fender
marks a 5 V drop across it.)

The tests catch unconnected pins, unknown parts and missing explanations.

### Turning a knob while it plays

Solving a whole riff again takes the biggest amps two seconds, too long to wait to hear a knob. So `site/pool.js` answers in
two goes, and `site/player-worklet.js`, in the browser's audio thread, crossfades from one to the next.

1. **Straight away, from where the riff is playing.** Every exact render keeps the solver's state each 512 samples. When a
   knob turns, workers carry on from the states just ahead of the playhead with the new setting, as a real amp does, and send
   the sound to the player as they solve it. The change gets 25 ms to settle before it's heard. For most knobs what's left is a
   percent or two at first, and well under one after that (`tests/test_player.py` holds it against the exact answer).
   The loudness is estimated against the version that was playing, first from 20 ms and then from the parts further on as
   they come in, and the player never lets a peak it holds clip.
2. **Then exactly, from rest**, in slices as above. That takes over when it's done, usually one to two seconds later.

A newer setting calls off the work on an older one within milliseconds, but never before its first notes are out, so a knob
that's still turning is heard on the way. A machine too slow to keep ahead of the riff skips the first go and waits.

From turning a knob to hearing it, in Chrome on an M3 Pro with 11 cores, in ms:

| Amp | Before | Now |
|---|---|---|
| Champ | 640 | 60 |
| Whole amp | 1590 (tone knobs: 210) | 60 to 120 |
| Bassman | 1640 to 3130 | 110 to 260 |
| Valco | 3280 to 3710 | 95 to 180 |

What limits it now is one core: a second of the Bassman takes it about 0.75 s to solve, so it has to start that far ahead.

### The speaker cabinet

What comes out of a circuit is heard through a speaker cabinet, picked next to Play in the lessons and the editor
(`site/cabinets.js`). A cabinet is an impulse response, played through the browser's `ConvolverNode` after everything else, so
changing it solves nothing: a worker only works out the loudness again. It doesn't touch the frequency curves, which
are the circuit's own.

- **Closed-back 4x12** is a recording of a real one, with a dynamic microphone up close. Amps start on it. Its source and licence
  (CC0) are in `site/cabinets/CREDITS.md`. A new recording needs the same: a licence that allows redistribution in a paid
  product, read at its source. Cabinets are named by what they are, not who makes them.
- **Open-back 1x12 (synthetic)** is worked out from a speaker's resonance, its presence peak, and the sound off its back.
- **Simple speaker filter** is what everything played through before. Pedals start on it, since no amp is modeled after them.
- **No cabinet**, and **your own WAV file**: 8 to 32-bit PCM or floating point, any usual sample rate, converted to 48 kHz. Stereo files
  use the left channel, and anything past a second is dropped. The file is kept in the browser's own storage and never sent anywhere.

The front page's tone knob and the overdrive builder still use the simple filter. A cabinet here is only a tone: the amps
drive a plain resistor, so they don't feel a real speaker's impedance rising at its resonance and in the treble.

### The WebAssembly kernel

`site/circuit.js` steps through a circuit sample by sample. That loop also lives in C, in `kernel/kernel.c`, compiled
to WebAssembly and embedded as base64 in `site/kernel-wasm.js`, which every page and worker loads before `circuit.js`.
When it's there, `circuit.js` hands each run's loop to it and keeps the rest: building the circuit, the operating
point, and the slow path for a step that won't settle. It is about two and a half times as fast; the whole amp,
real supply and all, plays in under 12 s on a 2-core machine. Without it (an old browser, or before it has compiled)
the JavaScript does the same work. It uses WebAssembly's vector instructions, which Safari has had since 16.4 (2023), and
Chrome and Firefox since 2021.

Each step's Newton iterations solve for the parts' currents rather than their voltages. A tube has two or three controlling
voltages but one current, so there are fewer equations, and the biggest amps solve about twice as fast as they did. The
comment on `step()` in `circuit.js` has the algebra, and the one exception: a junction conducting hard.

It's the same solver, not a second one: `tests/test_kernel.py` solves every circuit both ways and holds them to a
millionth. They differ only in their maths library (musl's `exp`, `log` and so on, in place of the browser's), so
the answers agree to rounding, not bit for bit.

If you change the loop in `run()`, change `kernel.c` to match and rebuild, which needs clang and wasm-ld
(`brew install llvm lld` on a Mac, `apt install clang lld` on Linux):

    kernel/build.sh

The built file names the `kernel.c` it came from, and the tests fail if they don't match, so CI needs no compiler.

Both lessons are solved from these files. The original `stage.cir` stays as the reference
the tests compare against, and still renders `quick.html`.

## Copyright and credits

© 2026 Noah Fenton. All rights reserved. The code, lessons and drawings are public to read, but no license is given to
copy, change or reuse them. That doesn't cover other people's work, which stays under its own terms:

- Dry guitar by Mike Oliphant, CC BY 4.0. See `samples/CREDITS.md`.
- The closed-back 4x12 speaker cabinet recording by Jester Dyne Productions, CC0 1.0. See `site/cabinets/CREDITS.md`.
