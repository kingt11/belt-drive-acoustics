"""JSON-in / JSON-out API used by the phone page's Advanced mode.

The page runs this module in the browser with Pyodide (real CPython compiled to
WebAssembly), so the advanced views use exactly the same analysis code as the
command-line tools. Every function takes and returns plain JSON-able data; the
page draws it with Plotly.

Clips are analyzed once and cached in this module by ``clip_id``.
"""

from __future__ import annotations

import json
import math

import numpy as np

from . import analyze as an
from . import calibrate as cal
from .physics import predict

VARIATION_DB = 6.0          # changes smaller than this are normal clip-to-clip variation
LEVEL_OFFSET_WARN_DB = 10.0  # overall level differs this much -> probably a setup difference
RPM_MISMATCH_WARN = 0.15     # baseline vs current RPM differ by more than this fraction
WATERFALL_FMAX = 1000.0
ORDER_MAX = 40.0
ORDER_POINTS = 4000

BASELINE_CAVEATS = [
    "A baseline comparison is a guide, not a measurement standard. Two clips can differ for "
    "reasons that have nothing to do with wear:",
    "probe position and contact pressure",
    "engine speed (clips are lined up by RPM, but load and idle hunting still differ)",
    "engine and accessory temperature",
    "phone placement in the stethoscope tube, and the phone's own audio processing",
    "background noise (fans, traffic, wind)",
    f"Changes under {VARIATION_DB:.0f} dB are treated as normal variation. Before trusting a change, "
    "re-record both setups the same way and check it repeats.",
]

_clips: dict[str, an.Result] = {}
_meta: dict[str, dict] = {}


def _j(obj):
    """Round-trip through json so numpy types never reach the JS side."""
    return json.loads(json.dumps(obj, default=_np_default))


def _np_default(o):
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    raise TypeError(type(o))


def _db(p):
    return 10.0 * np.log10(np.maximum(p, 1e-30))


def _decimate(f, db, full_below=2000.0, n_log=1500):
    """Full resolution below ``full_below`` Hz, max-hold on log-spaced bins above."""
    f = np.asarray(f)
    db = np.asarray(db)
    lo = f <= full_below
    fx, dx = list(f[lo]), list(db[lo])
    hi = ~lo & (f > 0)
    if hi.any():
        edges = np.geomspace(full_below, f[hi][-1] + 1e-9, n_log + 1)
        idx = np.searchsorted(edges, f[hi]) - 1
        fh, dh = f[hi], db[hi]
        for k in np.unique(idx):
            sel = idx == k
            j = int(np.argmax(dh[sel]))
            fx.append(float(fh[sel][j]))
            dx.append(float(dh[sel][j]))
    return [round(float(v), 3) for v in fx], [round(float(v), 2) for v in dx]


def _peak_json(pk):
    return {
        "hz": pk["hz"], "db": pk["db"], "prom_db": pk["prom_db"],
        "matches": [an.tag(ln) for ln in pk.get("matches", [])[:3]],
        "comb": bool(pk.get("comb", False)),
        "ref_db": pk.get("ref_db"),
        "ref_delta_db": pk.get("ref_delta_db"),
        "ref_verdict": pk.get("ref_verdict"),
    }


# --------------------------------------------------------------------- clips

def analyze_clip(clip_id: str, path: str, cfg_json: str, rpm: float | None = None,
                 component: str | None = None, name: str | None = None,
                 date: str | None = None) -> dict:
    """Analyze one WAV already written to ``path``; cache it; return plot data."""
    cfg = json.loads(cfg_json) if isinstance(cfg_json, str) else cfg_json
    res = an.analyze(path, cfg, rpm or None, component or None)
    meta = an.parse_name(name or path)
    _clips[clip_id] = res
    _meta[clip_id] = {"name": name or path, "date": date or _date_from_name(name or path),
                      "cfg": cfg}
    pf, pdb = _decimate(res.psd_f, _db(res.psd_p))
    out = {
        "clip_id": clip_id,
        "name": name or path,
        "date": _meta[clip_id]["date"],
        "component": res.component or meta.get("component"),
        "fs": res.fs,
        "duration_s": res.duration_s,
        "rpm": res.rpm,
        "findings": res.findings,
        "psd": {"f": pf, "db": pdb},
        "env": None,
        "lines": res.lines,
        "psd_peaks": [_peak_json(p) for p in res.psd_peaks],
        "env_peaks": [_peak_json(p) for p in res.env_peaks],
        "summary": summary(clip_id),
    }
    if res.env_f is not None:
        ef, edb = _decimate(res.env_f, _db(res.env_p), full_below=2000.0)
        out["env"] = {"f": ef, "db": edb}
    return _j(out)


def _date_from_name(name: str) -> str | None:
    import re

    m = re.search(r"(\d{4}-\d{2}-\d{2})", name)
    return m.group(1) if m else None


def forget(clip_id: str) -> None:
    _clips.pop(clip_id, None)
    _meta.pop(clip_id, None)


# -------------------------------------------------------------------- session

def session(clip_ids: list) -> dict:
    """Pair every clip with a reference clip from the same session (see analyze.py), refresh
    its findings, and summarize where each squeal tone is loudest."""
    ids = [c for c in clip_ids if c in _clips]
    if not ids:
        return _j({"clips": [], "summary": {"groups": []}})
    results = [_clips[c] for c in ids]
    names = [_meta[c]["name"] for c in ids]
    metas = []
    for c, r, n in zip(ids, results, names):
        m = an.clip_meta(n)
        m["rpm"] = m.get("rpm") or r.rpm["stated_rpm"]
        m["date"] = m.get("date") or _meta[c]["date"]
        m["is_reference"] = an.is_reference(r.component)
        metas.append(m)
    pairs = an.pair_references(metas)
    for k, c in enumerate(ids):
        cfg = _meta[c]["cfg"]
        if k in pairs:
            an.apply_reference(results[k], results[pairs[k]], cfg, ref_name=names[pairs[k]])
        elif results[k].reference is not None:
            an.clear_reference(results[k], cfg)
    out = {
        "clips": [{"clip_id": c, "findings": r.findings, "reference": r.reference,
                   "psd_peaks": [_peak_json(p) for p in r.psd_peaks],
                   "env_peaks": [_peak_json(p) for p in r.env_peaks]}
                  for c, r in zip(ids, results)],
        "summary": an.session_summary(results, metas, _meta[ids[0]]["cfg"], names=names),
    }
    return _j(out)


# ------------------------------------------------------------------ calibrate

def calibrate(clip_ids: list) -> dict:
    """Fit effective pulley sizes from the clips (see calibrate.py); suggestions only."""
    ids = [c for c in clip_ids if c in _clips]
    if not ids:
        return _j({"pulleys": [], "skipped_untrusted_rpm": [], "markdown": ""})
    out = cal.calibrate([_clips[c] for c in ids], _meta[ids[0]]["cfg"],
                        names=[_meta[c]["name"] for c in ids])
    out["markdown"] = cal.report_md(out)
    return _j(out)


# ------------------------------------------------------------------- baseline

def _orders(res: an.Result, f, p, omax=ORDER_MAX):
    fc = res.rpm["rpm_used"] / 60.0
    grid = np.linspace(0, omax, ORDER_POINTS)
    return grid, np.interp(grid, f / fc, _db(p))


def compare(cur_id: str, base_id: str) -> dict:
    """Baseline vs current on an order axis (frequency / crank rate)."""
    cur, base = _clips[cur_id], _clips[base_id]
    fc = cur.rpm["rpm_used"] / 60.0
    lines = cur.lines
    tol = _meta[cur_id]["cfg"]["analysis"]["match_tolerance_pct"]
    notes = []

    r_cur, r_base = cur.rpm["rpm_used"], base.rpm["rpm_used"]
    if abs(r_cur - r_base) / r_base > RPM_MISMATCH_WARN:
        notes.append(f"RPM differs a lot ({r_base:.0f} vs {r_cur:.0f}). Order alignment helps, but "
                     "load-dependent sounds won't line up. Record the baseline and current clip at "
                     "the same RPM where you can.")
    if cur.component and base.component and cur.component != base.component:
        notes.append(f"These are different components ({base.component} vs {cur.component}).")
    if cur.fs != base.fs:
        notes.append(f"Sample rates differ ({base.fs} vs {cur.fs} Hz).")

    out = {"rpm": {"current": r_cur, "baseline": r_base}, "caveats": BASELINE_CAVEATS,
           "variation_db": VARIATION_DB, "views": {}}
    for key, cf, cp, bf, bp in (("psd", cur.psd_f, cur.psd_p, base.psd_f, base.psd_p),
                                ("env", cur.env_f, cur.env_p, base.env_f, base.env_p)):
        if cf is None or bf is None:
            continue
        g, cdb = _orders(cur, cf, cp)
        _, bdb = _orders(base, bf, bp)
        raw = cdb - bdb
        offset = float(np.median(raw))
        diff = an.median_filter(raw - offset, size=5)
        if abs(offset) >= LEVEL_OFFSET_WARN_DB and key == "psd":
            notes.append(f"Overall level differs by {offset:+.0f} dB. That is usually contact pressure "
                         "or phone gain, not the part. It was removed before comparing, but treat "
                         "this comparison with extra caution.")
        # A "grew" peak must stand out in the difference AND be a real peak now.
        _, rel_now = an.whiten_db(np.power(10, cdb / 10.0))
        idx, _ = an.signal.find_peaks(diff, height=VARIATION_DB, distance=20)
        idx = sorted(idx, key=lambda i: diff[i], reverse=True)
        grew = []
        for i in idx:
            if rel_now[i] < an.PEAK_MIN_DB:
                continue
            hz = float(g[i] * fc)
            m = an.match_peak(hz, lines, tol, 1.0)
            grew.append({"order": float(g[i]), "hz_now": hz, "delta_db": float(diff[i]),
                         "matches": [an.tag(ln) for ln in m[:2]]})
            if len(grew) >= 10:
                break
        step = max(1, len(g) // 2000)
        out["views"][key] = {
            "order": [round(float(v), 4) for v in g[::step]],
            "current_db": [round(float(v), 2) for v in (cdb - offset)[::step]],
            "baseline_db": [round(float(v), 2) for v in bdb[::step]],
            "diff_db": [round(float(v), 2) for v in diff[::step]],
            "level_offset_db": offset,
            "grew": grew,
        }
    out["notes"] = notes
    n_grew = sum(len(v["grew"]) for v in out["views"].values())
    out["headline"] = (f"{n_grew} peak(s) grew by {VARIATION_DB:.0f} dB or more since the baseline."
                       if n_grew else
                       f"Nothing grew by {VARIATION_DB:.0f} dB or more since the baseline.")
    return _j(out)


# ------------------------------------------------------------------ waterfall

def _peaks_low(res: an.Result, fmax=WATERFALL_FMAX):
    pk = [p for p in res.psd_peaks if p["hz"] <= fmax]
    pk += [dict(p, env=True) for p in res.env_peaks if p["hz"] <= fmax]
    return pk


def waterfall(clip_ids: list, component: str | None = None) -> dict:
    """Clips of one part at several RPMs: spectra stacked, plus which peaks move with RPM."""
    clips = sorted(((cid, _clips[cid]) for cid in clip_ids), key=lambda t: t[1].rpm["rpm_used"])
    traces, notes = [], []
    for cid, res in clips:
        m = res.psd_f <= WATERFALL_FMAX
        lines = [ln for ln in res.lines if ln["hz"] <= WATERFALL_FMAX and
                 (not component or ln["component"] in (component, "engine"))]
        traces.append({"clip_id": cid, "name": _meta[cid]["name"], "rpm": res.rpm["rpm_used"],
                       "f": [round(float(v), 3) for v in res.psd_f[m]],
                       "db": [round(float(v), 2) for v in _db(res.psd_p[m])],
                       "lines": [{"label": ln["label"], "component": ln["component"],
                                  "kind": ln["kind"], "harmonic": ln["harmonic"], "hz": ln["hz"]}
                                 for ln in lines]})
    rpms = [res.rpm["rpm_used"] for _, res in clips]
    tracks = []
    if len(clips) < 2:
        notes.append("Load at least two clips of the same part at different RPMs.")
    elif max(rpms) / min(rpms) < 1.10:
        notes.append("The clips' RPMs are within 10 % of each other; record at clearly different "
                     "speeds (e.g. idle, 1500, 2500) so moving and fixed lines can be told apart.")
    else:
        ref_id, ref = max(clips, key=lambda t: len(_peaks_low(t[1])))
        fc_ref = ref.rpm["rpm_used"] / 60.0
        others = [(cid, r) for cid, r in clips if cid != ref_id]
        seen = set()
        for pk in sorted(_peaks_low(ref), key=lambda p: -p["prom_db"])[:15]:
            order = pk["hz"] / fc_ref
            key = round(order, 1), bool(pk.get("env"))
            if key in seen:
                continue
            seen.add(key)
            scales = fixed = 0
            for _, r in others:
                fc = r.rpm["rpm_used"] / 60.0
                src = r.env_peaks if pk.get("env") else r.psd_peaks
                hz_list = np.array([p["hz"] for p in src]) if src else np.array([])
                w_s = max(0.02 * order * fc, 1.0)
                w_f = max(0.02 * pk["hz"], 1.0)
                if hz_list.size and np.min(np.abs(hz_list - order * fc)) < w_s:
                    scales += 1
                elif hz_list.size and np.min(np.abs(hz_list - pk["hz"])) < w_f:
                    fixed += 1
            n = len(others)
            if scales >= math.ceil(n / 2) and scales > fixed:
                verdict = "moves with RPM (rotating source)"
            elif fixed > scales and fixed >= math.ceil(n / 2):
                verdict = "fixed frequency (resonance or electrical, not a rotating part)"
            else:
                verdict = "not consistent across clips"
            tracks.append({"order": order, "hz_ref": pk["hz"], "rpm_ref": ref.rpm["rpm_used"],
                           "spectrum": "envelope" if pk.get("env") else "PSD",
                           "prom_db": pk["prom_db"], "matches": [an.tag(ln) for ln in pk["matches"][:2]],
                           "scales": scales, "fixed": fixed, "of": n, "verdict": verdict})
    return _j({"traces": traces, "tracks": tracks, "notes": notes})


# -------------------------------------------------------------------- history

def summary(clip_id: str) -> dict:
    """Small per-clip record the page keeps for the history trend (in the browser only)."""
    res = _clips[clip_id]
    meta = _meta[clip_id]
    _, rel_env = an.whiten_db(res.env_p) if res.env_f is not None else (None, None)
    band = (res.psd_f >= 100) & (res.psd_f <= 5000)
    broadband = float(np.median(_db(res.psd_p[band]))) if band.any() else None
    levels = {}
    comp = res.component
    for ln in res.lines:
        if ln["kind"] not in an.DEFECT_KINDS or (comp and ln["component"] != comp):
            continue
        if ln.get("harmonic", 1) > 1:
            continue  # fundamentals only
        if rel_env is not None:
            # strongest envelope level anywhere in the line's slip band (+ match tolerance)
            tol = meta["cfg"]["analysis"]["match_tolerance_pct"] / 100.0
            df = res.env_f[1] - res.env_f[0]
            sel = (res.env_f >= ln["lo"] * (1 - tol) - df) & (res.env_f <= ln["hi"] * (1 + tol) + df)
            if sel.any():
                levels[f"{ln['component']}: {ln['label']}"] = round(float(np.max(rel_env[sel])), 2)
    return _j({"clip_id": clip_id, "name": meta["name"], "date": meta["date"],
               "component": comp, "rpm": res.rpm["rpm_used"], "broadband_db": broadband,
               "defect_env_db": levels,
               "flags": [s.split(":")[0] for s in res.findings
                         if s.startswith(("BEARING SUSPECT", "SQUEAL"))]})
