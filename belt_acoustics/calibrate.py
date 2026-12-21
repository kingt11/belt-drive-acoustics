"""Calibrate pulley sizes from real recordings.

    python -m belt_acoustics.calibrate recordings/*_2026-12-22.wav
    python -m belt_acoustics.calibrate recordings/*.wav --config config/vehicle.yaml

Every predicted pulley line comes from crank speed x (crank size / pulley size). The crank
speed is measured from the firing frequency in each clip, so the error is in the sizes:
calipered sizes are close, but the belt drives on a pitch line 1-3 mm outside the ribs,
and slip lowers the real speed a little further.

For each driven pulley this searches speed ratios within +-20 % of the configured one and
scores how strongly the pulley's own shaft rate (1x-4x) shows up, summed over every clip
probed at that pulley. A real shaft line moves in proportion to RPM, so a ratio is only
called **confident** when clips at two or more clearly different RPMs each show at least
two of its harmonics: a spinning part shows up at several multiples of its speed at once,
a coincidence with a stray peak rarely does. Harmonics within a peak's width of an engine
order (crank 1x, 2x, ... firing) are skipped: the engine is louder there and would decide
the fit. For the alternator, the charging
whine at 36x shaft speed (12-pole, 3-phase alternator) is scored too.

The result is an *effective* size (pitch line and average slip included), relative to the
configured crank size. It is a suggestion: nothing is changed in the config.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

from . import analyze as an
from . import config as config_mod
from .physics import crank_hz

SEARCH_PCT = 20.0        # search ratios within this of the configured ratio
GRID = 1601              # 0.025 % steps over +-20 %
HARMONICS = (1, 2, 3, 4)
ALT_WHINE = 36           # charging ripple: 6 pulses per electrical cycle x 6 pole pairs
ALT_WHINE_WEIGHT = 0.5   # one harmonic among several; don't let it decide alone
PEAK_DB = 6.0            # a harmonic counts as evidence at this level above background
CAP_DB = 25.0            # cap per-harmonic score so one huge peak can't decide alone
ORDER_MASK = 0.01        # skip harmonics within 1 % of an engine order ...
ORDER_MASK_BINS = 4      # ... or within this many PSD bins of it, whichever is wider
MIN_HARMONICS = 2        # harmonics per clip needed for that clip to count as evidence
DISTINCT_RPM = 0.15      # RPMs this far apart count as different speeds
RUNNER_UP_GAP = 0.015    # a runner-up must be at least this far (fraction) from the best ratio
CONFIDENT_MARGIN = 1.3   # best score must beat the runner-up by this factor


def _level(res: an.Result, hz: float) -> float:
    """dB above background at hz in the PSD (max over the 3 nearest bins), 0 if outside."""
    f, rel = res.psd_f, res.psd_rel
    df = f[1] - f[0]
    i = int(round(hz / df))
    if i < 1 or i >= len(f) - 1:
        return 0.0
    return max(float(np.max(rel[i - 1:i + 2])), 0.0)


def _harmonics(component: str) -> list[tuple[int, float]]:
    hs = [(h, 1.0) for h in HARMONICS]
    if component == "alternator":
        hs.append((ALT_WHINE, ALT_WHINE_WEIGHT))
    return hs


def _masked(r: an.Result, f: float, fc: float) -> bool:
    """Is f within a peak's width of an engine order (a multiple of crank speed fc)?"""
    k = max(round(f / fc), 1)
    df = r.psd_f[1] - r.psd_f[0]
    return abs(f - k * fc) < max(ORDER_MASK * f, ORDER_MASK_BINS * df)


def _score(clips: list[an.Result], q: float, hs) -> float:
    s = 0.0
    for r in clips:
        fc = crank_hz(r.rpm["rpm_used"])
        for h, w in hs:
            f = h * q * fc
            if not _masked(r, f, fc):
                s += w * min(_level(r, f), CAP_DB)
    return s


def _rpm_groups(rpms: list[float]) -> int:
    groups: list[float] = []
    for r in sorted(rpms):
        if not groups or r > groups[-1] * (1 + DISTINCT_RPM):
            groups.append(r)
    return len(groups)


def calibrate_pulley(name: str, cfg: dict, clips: list[an.Result], names: dict | None = None) -> dict:
    pulleys = cfg["pulleys"]
    d_crank = next(p["dia_mm"] for p in pulleys.values() if p.get("driver"))
    d = pulleys[name]["dia_mm"]
    q0 = d_crank / d
    hs = _harmonics(name)
    grid = q0 * (1 + np.linspace(-SEARCH_PCT, SEARCH_PCT, GRID) / 100.0)
    scores = np.array([_score(clips, q, hs) for q in grid])
    k = int(np.argmax(scores))
    qb, best = float(grid[k]), float(scores[k])
    far = np.abs(grid - qb) > RUNNER_UP_GAP * qb
    runner = float(scores[far].max()) if far.any() else 0.0
    q_runner = float(grid[far][np.argmax(scores[far])]) if far.any() else None

    evidence, rpms, masked = [], [], set()
    for r in clips:
        fc = crank_hz(r.rpm["rpm_used"])
        hits = []
        for h, _ in hs:
            f = h * qb * fc
            if _masked(r, f, fc):
                masked.add(h)
            elif _level(r, f) >= PEAK_DB:
                hits.append({"h": h, "hz": f, "db": _level(r, f)})
        evidence.append({"clip": (names or {}).get(id(r)) or Path(r.path).name,
                         "rpm": r.rpm["rpm_used"], "hits": hits})
        if len(hits) >= MIN_HARMONICS:
            rpms.append(r.rpm["rpm_used"])
    n_hits = sum(len(e["hits"]) for e in evidence)
    n_rpm = _rpm_groups(rpms)

    notes = []
    if masked:
        notes.append("Skipped harmonic(s) " + ", ".join(f"{h}x" for h in sorted(masked)) +
                     " in some clips: they fall on an engine order.")
    for other, p in pulleys.items():
        if other == name or p.get("driver"):
            continue
        qo = d_crank / p["dia_mm"]
        if any(abs(h * qb - g * qo) < 0.01 * h * qb for h in HARMONICS for g in HARMONICS):
            notes.append(f"Close to a harmonic of {other}'s predicted speed: the peaks could be "
                         f"{other}'s. Check with a clip probed at {other}.")
            break
    if name == "alternator":
        whine = [x for e in evidence for x in e["hits"] if x["h"] == ALT_WHINE]
        if whine:
            notes.append(f"Charging whine found at {ALT_WHINE}x shaft speed in {len(whine)} clip(s), "
                         "a strong independent check of this ratio.")

    margin = best / runner if runner > 0 else float("inf")
    if n_rpm == 0 and not any(len(e["hits"]) >= MIN_HARMONICS for e in evidence):
        verdict = "no evidence"
    elif n_rpm >= 2 and margin >= CONFIDENT_MARGIN:
        verdict = "confident"
    else:
        verdict = "tentative"
        if n_rpm < 2:
            notes.append(f"Needs clips at two or more speeds that each show at least "
                         f"{MIN_HARMONICS} harmonics of this pulley ({n_rpm} so far). Record this "
                         f"spot at idle, ~1500 and ~2500 RPM.")
        elif margin < CONFIDENT_MARGIN and q_runner is not None:
            notes.append(f"Another size fits almost as well ({d_crank / q_runner:.1f} mm): "
                         "record more clips before changing anything.")

    suggested = d_crank / qb
    return {
        "component": name,
        "current_dia_mm": d,
        "suggested_dia_mm": round(suggested, 1) if verdict != "no evidence" else None,
        "change_pct": round(100.0 * (suggested - d) / d, 2) if verdict != "no evidence" else None,
        "ratio_current": q0,
        "ratio_fit": qb if verdict != "no evidence" else None,
        "verdict": verdict,
        "harmonics_found": n_hits,
        "speeds_with_evidence": n_rpm,
        "score_margin": None if margin == float("inf") else round(margin, 2),
        "clips": [e for e in evidence],
        "notes": notes,
    }


def calibrate(results: list[an.Result], cfg: dict, names: list | None = None) -> dict:
    """Fit every driven pulley from the clips probed at it, using clips whose RPM was
    confirmed from the firing frequency. ``names`` are display names (default: file names)."""
    nm = {id(r): n for r, n in zip(results, names)} if names else {}
    usable = [r for r in results if r.rpm["trusted"]]
    skipped = [nm.get(id(r)) or Path(r.path).name for r in results if not r.rpm["trusted"]]
    out = []
    for name, p in cfg["pulleys"].items():
        if p.get("driver"):
            continue
        mine = [r for r in usable if r.component == name]
        if mine:
            out.append(calibrate_pulley(name, cfg, mine, nm))
        else:
            # Away from the pulley its lines are weak and other parts' lines dominate: a fit
            # from other spots' clips would mostly find coincidences, so don't try.
            out.append({"component": name, "current_dia_mm": p["dia_mm"], "verdict": "not recorded",
                        "suggested_dia_mm": None, "change_pct": None, "clips": [],
                        "harmonics_found": 0, "speeds_with_evidence": 0, "score_margin": None,
                        "notes": [f"No clip probed at {name} with a confirmed RPM."]})
    crank = next(n for n, p in cfg["pulleys"].items() if p.get("driver"))
    return {"pulleys": out, "crank": crank,
            "crank_dia_mm": cfg["pulleys"][crank]["dia_mm"],
            "skipped_untrusted_rpm": skipped}


def report_md(cal: dict) -> str:
    L = ["# Pulley calibration", "",
         f"Sizes are effective sizes relative to the configured crank size "
         f"({cal['crank_dia_mm']:g} mm): pitch line and average belt slip included. If you "
         f"re-measure the crank, run this again. Nothing has been changed in your config.", "",
         "| pulley | configured mm | fits like mm | change | verdict | evidence |",
         "|---|---:|---:|---:|---|---|"]
    for p in cal["pulleys"]:
        sug = f"{p['suggested_dia_mm']:.1f}" if p["suggested_dia_mm"] else "-"
        ch = f"{p['change_pct']:+.1f} %" if p["change_pct"] is not None else "-"
        ev = f"{p['harmonics_found']} peaks at {p['speeds_with_evidence']} speed(s)"
        L.append(f"| {p['component']} | {p['current_dia_mm']:g} | {sug} | {ch} | {p['verdict']} | {ev} |")
    for p in cal["pulleys"]:
        if p["notes"] or p["harmonics_found"]:
            L += ["", f"## {p['component']}", ""]
            L += [f"- {n}" for n in p["notes"]]
            for e in p["clips"]:
                if e["hits"]:
                    L.append(f"- {e['clip']} ({e['rpm']:.0f} RPM): " + ", ".join(
                        f"{x['h']}x at {x['hz']:.1f} Hz ({x['db']:.0f} dB)" for x in e["hits"]))
    conf = [p for p in cal["pulleys"] if p["verdict"] == "confident" and abs(p["change_pct"]) >= 0.5]
    if conf:
        L += ["", "## Suggested config change (confident fits only)", "", "```yaml", "pulleys:"]
        for p in conf:
            L += [f"  {p['component']}:", f"    dia_mm: {p['suggested_dia_mm']}   "
                  f"# was {p['current_dia_mm']:g}, effective size from calibration"]
        L.append("```")
    if cal["skipped_untrusted_rpm"]:
        L += ["", "Not used (RPM not confirmed from the firing frequency): " +
              ", ".join(cal["skipped_untrusted_rpm"])]
    return "\n".join(L) + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("wav", nargs="+")
    ap.add_argument("--config", help="vehicle YAML")
    ap.add_argument("--out", help="report path (default: calibration_report.md next to the first WAV)")
    a = ap.parse_args(argv)
    cfg = config_mod.load(a.config)
    results = [an.analyze(Path(w), cfg) for w in a.wav]
    md = report_md(calibrate(results, cfg))
    out = Path(a.out) if a.out else Path(a.wav[0]).parent / "calibration_report.md"
    out.write_text(md)
    print(md)
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
