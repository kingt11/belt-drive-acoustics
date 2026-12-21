# belt-drive-acoustics

Predict the frequencies each part of an engine's accessory belt drive *should* make at a
given RPM, then compare them with recordings taken through a mechanic's stethoscope.

There is no usable library of "known-good" accessory sounds, and absolute comparisons
don't work anyway (probe placement, pressure and RPM all change the sound). So instead of
matching against reference audio, this tool works from the physics:

- **pulley ratios** → shaft speed of every pulley (with a belt-slip band)
- **belt length** → belt-pass rate (a damaged rib ticks at this rate)
- **bearing geometry** → outer/inner race, ball-spin and cage defect frequencies
- **cylinder count** → engine firing frequency, used to *measure* the real RPM from the recording

Then it marks which peaks in your recording line up with which part.

**Phone page:** https://kingt11.github.io/belt-drive-acoustics/

## Contents

| | |
|---|---|
| `belt_acoustics/calc.py` | RPM → table of predicted frequencies (Markdown or CSV) |
| `belt_acoustics/analyze.py` | WAV → spectrogram, PSD, envelope spectrum, peak matching, findings, baseline comparison |
| `web/` | Phone page: prediction table, WAV analysis, live-mic spectrogram + 15 s recorder, Advanced mode |
| `belt_acoustics/webapi.py` | JSON API the page's Advanced mode runs in the browser |
| `config/vehicle.example.yaml` | Generic example config (copy it to make yours) |
| `config/profiles/site.yaml` | The sample vehicle the hosted phone page loads by default |
| `config/bearings.yaml` | Bearing geometry catalog |

## Setup

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install -e '.[test]'
cp config/vehicle.example.yaml config/vehicle.yaml   # your vehicle (gitignored)
cp .env.example .env                                 # optional: VEHICLE_LABEL for report titles
ln -sf ../../scripts/check_private.sh .git/hooks/pre-commit   # optional leak guard
vim config/vehicle.yaml
```

Already entered your vehicle on the phone page? Use its **Download JSON** file instead:
`python -m belt_acoustics.calc --config my-vehicle.json` (JSON works anywhere YAML does).

### Which vehicle config is used

The command-line tools take the first of:
1. `--config FILE`
2. `VEHICLE_CONFIG` (environment or `.env`)
3. `config/vehicle.yaml`: yours, gitignored
4. `config/vehicle.example.yaml`: generic numbers, with a warning

`config/profiles/site.yaml` is only the phone page's default sample. A fresh clone never
uses it unless you point `VEHICLE_CONFIG` at it.

### Keeping personal info out of git

This repository is **public**, so this matters.

Your own `config/vehicle.yaml` is gitignored. The committed site profile holds
**measurements only**: no vehicle name, owner, VIN or location, there or anywhere else in
the repo. Personal settings live outside git:

| Setting | On your computer | In cloud sessions |
|---|---|---|
| `VEHICLE_LABEL`, `VEHICLE_ENGINE` (report titles) | `.env` (gitignored) | environment variables in the cloud environment settings |
| Leak-guard terms | `.private-patterns` (gitignored, one regex per line) | `PRIVATE_PATTERNS` env var (one regex, terms joined with `\|`) |

The leak guard (`scripts/check_private.sh`) runs as a pre-commit hook. It fails the commit
if any staged file contains one of your private terms; `--all` scans every tracked
file plus the commit log. Recordings, generated plots and reports stay gitignored.

## Filling in the config

Either fill in **Enter my vehicle** on the phone page, or edit `config/vehicle.yaml`.
Measure each pulley's diameter **at the belt contact surface** (where the ribs ride), with
calipers or a tape. Get the belt length from the part number on the belt or receipt. Leave
`placeholder: true` on any value you haven't measured yet: every predicted line that
depends on it is tagged `*` in the output.

Bearings, per pulley (a list, so front and rear can both go in):

```yaml
bearings:
  - {name: front, designation: "6203"}                  # looked up in config/bearings.yaml
  - {name: rear, n: 8, ball_dia_mm: 6.75, pitch_dia_mm: 28.5, verified: true}
  - {name: shaft, n: 8}                                 # ball count only → rule of thumb, tagged ~
```

The part number of the alternator, pump or idler pulley usually leads to its bearing
designation, which is often stamped on the bearing seal too. Ball counts vary by
manufacturer: only `6203` in the catalog is checked against a manufacturer page. The
others are typical values, tagged `~`, until you confirm them and set `verified: true`.

## Quick start

```sh
python -m belt_acoustics.calc --rpm 700 1500 2500
python -m belt_acoustics.calc --rpm 700 --component ps_pump --format csv

python -m belt_acoustics.analyze recordings/pspump_1500rpm_2026-12-07.wav
python -m belt_acoustics.analyze recordings/pspump_1500rpm_2027-03-01.wav \
       --compare recordings/pspump_1500rpm_2026-12-07.wav
python -m belt_acoustics.analyze recordings/*_2026-12-22.wav       # a whole session

python tests/synth.py recordings/      # demo WAVs (healthy / bearing defect / squeal) to try it on
```

`analyze` reads the component and RPM from the file name (`<component>_<rpm>rpm_<date>.wav`).
It writes `<name>_analysis.png` and `<name>_report.md` next to the WAV.

**Reference spot.** Give it several clips and include one named `reference_<rpm>rpm_<date>.wav`
(a bracket or head bolt with no rotating part nearby). Every clip from the same date, cold/warm
tag and RPM (within 15 %) is compared with it, peak by peak: **local** means the peak stands
at least 6 dB further above that clip's background than the same frequency does at the
reference, **shared** means it's about as strong there (engine-wide, or carried from another
part). Rotating content is compared at the same order, a squeal at the same Hz. With several
clips it also writes `session_report.md`, ranking the spots by how loud each squeal tone is.
`--reference REF.wav` forces one reference. A `-cold` / `-warm` tag after the part name
(`pspump-cold_1500rpm_...`) keeps cold and warm sessions apart.

### Checking the predictions against your engine

The predicted lines are only as good as the config. The engine speed checks itself (the
analyzer measures RPM from the firing frequency; compare it with your tach), but every pulley
line also depends on crank size ÷ pulley size, and calipered sizes miss the belt's pitch line
by 1–3 mm. Bearing lines stay approximate (`~`) until the bearing part numbers are known.

`calibrate` fits each pulley's *effective* size from real recordings:

```sh
python -m belt_acoustics.calibrate recordings/*_2026-12-22.wav
```

For every pulley with clips probed at it, it searches sizes within ±20 % for the one whose
shaft rate (1×–4×, plus the alternator's charging whine at 36×) best matches the peaks.
A fit is **confident** only when clips at two or more speeds each show at least two of
those harmonics; harmonics on top of engine orders are skipped. It writes
`calibration_report.md` with a YAML snippet for confident fits and changes nothing itself.
Advanced mode has the same check under **Calibrate**.

The tests run it on synthetic engines whose true pulley is 5 % off the config: it recovers
the size to within 1 %, and it refuses a confident fit from noise, a fixed tone, a
neighbouring pulley's lines or a single speed. Synthetic tests only show the logic is
sound; whether real recordings show clear shaft lines is something only a real session can
answer.

## Phone page

`web/` is a static page with no build step, live at
https://kingt11.github.io/belt-drive-acoustics/. It's published with GitHub Pages
(`.github/workflows/pages.yml`), and the mic needs HTTPS, which Pages provides.

**Vehicle profiles** (picker at the top of the page):
- **Default profile:** the site's sample vehicle (`config/profiles/site.yaml`).
- **Generic example:** made-up numbers for trying the tool.
- **My vehicle:** tap **Enter my vehicle** and fill in the form. It takes inches or mm, one row per pulley, and a bearing picked from a list or entered as ball count/geometry. It checks your entries, then saves them in your browser only, never uploaded. **Download JSON** / **Load JSON** move it between devices or into the Python tools.

### Advanced analysis (beta)

Tap **Start Python engine** to run the real `belt_acoustics` Python code *in the browser*
with [Pyodide](https://pyodide.org) (CPython compiled to WebAssembly). It needs no server
and nothing is uploaded. The first start downloads about 30 MB, which the browser caches.
It adds interactive (pinch-to-zoom) Plotly views:

- **Spectrum:** PSD and envelope spectrum with predicted bands. Tap a peak to see what it matches.
- **Baseline:** an older clip against a newer one of the same part. They're lined up by RPM (order axis) and level-matched, with what grew called out.
- **Waterfall:** one part at several RPMs, stacked. Lines from a rotating part slant as RPM rises; fixed lines (resonances, electrical hum) stay put. A table labels each peak.
- **History:** envelope level at each bearing defect frequency, per date, kept in that browser only (export/import as JSON).

> **The baseline is a guide, not a measurement standard.** Two clips differ for reasons
> unrelated to wear: probe position and pressure, RPM and load, temperature, phone
> placement in the tube, background noise. Overall level differences are removed before
> comparing, and changes under 6 dB are treated as normal variation. Before trusting a
> change, re-record both the same way and check it repeats.

To try the page locally: `scripts/build_site.sh && cd _site && python3 -m http.server`.
To develop Advanced mode without downloading Pyodide, use `scripts/build_site.sh && python
scripts/dev_server.py`, then open the printed `?pybridge=local` URL. Calls then go to
CPython on that local server, running the same `webapi.py`.

### Updates and other users

- A visitor's vehicle, history and recordings live in their own browser. Site updates don't touch them, and saved data from older versions is converted automatically.
- Every push runs the Python tests, the JS parity tests, and a browser test that loads real Pyodide and exercises Advanced mode. The site publishes only from `main`, and only if all of those pass (`.github/workflows/ci.yml`).
- The page footer shows the version (commit) and build time.

- **Analyze recording:** pick one WAV or a whole session to get findings, PSD and envelope plots with the predicted bands, and a peak table. With a reference clip in the session, each peak is marked local / shared / unclear, and a "where is it loudest" summary ranks the spots for each squeal tone.
- **Live mic:** a scrolling spectrogram with ticks for the selected component's predicted lines. **Record 15 s** saves a WAV named for the component, cold/warm and RPM, adds it to the page's session and analyzes it right away. Choose **reference spot** as the component for reference takes.

## How the predictions are calculated

The page's **How these are calculated** card shows these with your own numbers.

1. **Crank:** `RPM ÷ 60` (e.g. 700 RPM = 11.67 Hz).
2. **Each pulley:** `crank Hz × crank Ø ÷ pulley Ø`. Belt slip makes driven pulleys up to ~3 % slower, hence the bands.
3. **Engine firing:** a 4-stroke fires each cylinder every 2 turns, so firings per turn = `cylinders ÷ 2` (3 for a six), giving firing Hz = `crank Hz × 3` = RPM ÷ 20. Lines marked **×2, ×3, ×4 (harmonic)** are multiples of that one frequency, not cylinder numbers. The phone mic misses the low fundamental but hears the multiples, which the tool uses to measure the real RPM.
4. **Belt pass:** `π × crank Ø × crank Hz ÷ belt length`.
5. **Bearing fault tones**, from shaft speed, ball count n, ball Ø d, pitch Ø D:
   - BPFO (outer race): `n/2 × shaft × (1 − d/D)`
   - BPFI (inner race): `n/2 × shaft × (1 + d/D)`
   - BSF (ball): `D/(2d) × shaft × (1 − (d/D)²)`
   - FTF (cage): `shaft/2 × (1 − d/D)`

   With only a ball count, the rule of thumb BPFO ≈ 0.4·n·shaft, BPFI ≈ 0.6·n·shaft is used (marked `~`).
6. **Shaft harmonics** ×2, ×3 for every pulley: strong ×1 suggests imbalance, strong ×2/×3 misalignment or looseness.

## Where to probe

The page has a tap-able diagram. It's generic: layouts vary, so match by **part**, not position. In short, probe the **stationary metal closest to each bearing**:

| Part | Probe | Avoid |
|---|---|---|
| Alternator | front housing behind the pulley (mounting ear / through-bolt head); rear housing centre for the rear bearing | the pulley |
| Power steering pump | pump body just behind the pulley, or a bolt into the pump | the reservoir (fluid noise) |
| Water pump | a pump-housing bolt head next to the shaft, from the side and low | **the fan**, which shares the shaft |
| Idler pulley | the centre bolt head (sits on the bearing) | the spinning pulley face |
| Tensioner | pulley centre bolt; arm pivot bolt | the arm while running |
| Crank | timing cover next to the crank seal | **the damper and its bolt** (they spin) |
| Reference | a bracket or head bolt with nothing rotating nearby, to hear normal background | |

Use the probe tip on bare metal with steady pressure. Mark spots with a paint pen so later recordings match. **Shut the engine off before moving the probe near the fan or belt.**

## Diagnose in this order

1. **Water spray test** (engine running, while it squeaks): mist the ribbed side of the belt.
   - Quieter for a moment → alignment or a glazed belt.
   - Louder → slipping or low tension.
2. **Belt off, spin each pulley by hand.** Good: smooth, slight resistance, stops quickly.
   Bad: rough, gritty, noisy, or wobbles.
3. **Stethoscope recordings + this tool**, to pin down which bearing, or to keep a baseline for later.

## Recording protocol

1. Engine **warm**, held at a steady RPM. Note the RPM for every clip (the tool also estimates it from the firing frequency).
2. Probe on a **stationary** part only: center bolt, housing, mounting boss. Never on the belt or a spinning face. Keep hands, hair, sleeves and the stethoscope tube clear of the belt and fan.
3. Phone mic sealed into the stethoscope earpiece tube (tape or a printed adapter).
4. **Android:** use a recorder that can pick an *unprocessed/raw* audio source and save 48 kHz WAV (RecForge II, for example), or the phone page's own recorder. Normal voice recording applies noise suppression and auto-gain, which wipe out exactly the detail you want.
5. 10–15 s per clip, same contact pressure each time. Each component at idle, about 1500 and about 2500 RPM.
6. **Reference spot first and last** in every session, at each RPM you use. It lets the analyzer tell local sounds from engine-wide ones, and the two takes show whether the engine changed during the session.
7. Name files `component_rpm_date.wav`, e.g. `pspump_1500rpm_2026-12-07.wav`; `reference_1500rpm_2026-12-07.wav` for the reference; add `-cold` or `-warm` after the part name for a cold vs warm comparison (`pspump-cold_1500rpm_...`). For two reference takes add `_take2` at the end.
8. **Record a baseline set now**, while things seem fine, so later comparisons are against this engine, not a guess.

## Reading the output

| What you see | What it suggests |
|---|---|
| Envelope-spectrum peak on a component's BPFO/BPFI/BSF (and its 2x) that **moves with RPM** when you record at a second speed | That bearing is the suspect (outer race / inner race / ball) |
| High-frequency "comb" of evenly spaced peaks | Repetitive impacts ringing the housing; the spacing is the impact rate |
| Strong 2x/3x shaft rate on one component | Misalignment or looseness; strong 1x is imbalance |
| Strong narrow tone above 1 kHz matching no rotating frequency, changing with load or moisture | Belt stick-slip squeal, not a bearing |
| Smooth broadband noise, no flagged peaks | Healthy |
| A finding marked **LOCAL** | Much stronger here than at the reference spot: the source is at or near this part |
| A finding marked **SHARED** | About as strong at the reference: engine-wide or carried from another part; check the session summary for where it's loudest |

Why the **envelope spectrum** matters: phone mics roll off below about 80–100 Hz, which is
where shaft rates and many defect frequencies sit. A bearing defect also makes
impacts that ring the housing at a few kHz, repeating at the defect rate. Band-passing that
ringing (2–8 kHz by default) and taking its envelope brings the defect rate back out clearly.

Line positions are only as good as the pulley measurements. Treat `*` (placeholder) and
`~` (approximate) lines as rough until the config is measured.

## Tests

```sh
pytest -q                     # physics, synthetic-signal analysis, JS parity, privacy guard
node tests/test_parity.cjs    # web/physics.js vs tests/golden.json
```

If you change a formula in `physics.py`, port it to `web/physics.js` and regenerate the
page assets and golden vectors: `python -m belt_acoustics.export_web --web-assets`. Run that
too after editing `config/profiles/site.yaml`, `config/vehicle.example.yaml` or
`config/bearings.yaml`; a test fails if the committed page files are stale.

## Ideas for later

- Anomaly detection trained on your own baseline recordings (autoencoder, as in the DCASE / MIMII machine-sound work) once there are enough clips.
- Extend the config to wheel bearings, transmission input bearing and throwout bearing (clutch-pedal-dependent noise).

## License

MIT, see [LICENSE](LICENSE).
