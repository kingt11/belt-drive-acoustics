"""WAV in -> spectra with predicted lines overlaid, peak matching, findings.

    python -m belt_acoustics.analyze recordings/pspump_1500rpm_2026-12-07.wav
    python -m belt_acoustics.analyze clip.wav --rpm 1500 --component alternator
    python -m belt_acoustics.analyze now.wav --compare baseline.wav

RPM and component are read from the file name when it follows
``<component>_<rpm>rpm_<date>.wav``; command-line flags override.

Outputs (next to the WAV unless --out is given):
  <name>_analysis.png   spectrogram, PSD (low + full range), envelope spectrum
  <name>_report.md      RPM estimate, peak tables, findings
  <name>_compare.png    only with --compare
"""

from __future__ import annotations

import argparse
import math
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from scipy import signal
from scipy.io import wavfile
from scipy.ndimage import median_filter

from . import config as config_mod
from .physics import firing_hz, predict

DEFECT_KINDS = ("BPFO", "BPFI", "BSF", "FTF")
TARGET_RES_HZ = 0.5          # aim for this PSD frequency resolution
BASELINE_BINS = 31           # median-filter width for the spectral baseline
PEAK_MIN_DB = 6.0            # peak must stand this far above the local baseline
SQUEAL_MIN_DB = 15.0         # narrowband tone this strong above baseline -> squeal candidate
RPM_MIN_PROM_DB = 6.0        # firing-peak evidence needed to trust the RPM estimate
BEARING_STRONG_DB = 10.0     # envelope defect peak this strong -> "BEARING SUSPECT"
ENV_MAX_HZ = 1000.0          # envelope spectrum range
FNAME_RE = re.compile(r"^(?P<component>[A-Za-z0-9_-]+?)_(?P<rpm>\d+(?:\.\d+)?)rpm", re.I)
COMB_MIN_SPACING_HZ = 20.0   # envelope peaks above this define comb spacings: a high-frequency
                             # "tone" with a neighbour one spacing away is part of a comb
                             # (impacts ringing a resonance), not a belt squeal


# ----------------------------------------------------------------------------- I/O

def load_wav(path) -> tuple[np.ndarray, int]:
    fs, x = wavfile.read(str(path))
    if x.ndim > 1:
        x = x.mean(axis=1)
    if np.issubdtype(x.dtype, np.integer):
        info = np.iinfo(x.dtype)
        x = x.astype(np.float64)
        if info.min == 0:            # unsigned 8-bit
            x = (x - 128.0) / 128.0
        else:
            x = x / max(abs(info.min), info.max)
    else:
        x = x.astype(np.float64)
    x = x - x.mean()
    peak = np.max(np.abs(x)) if x.size else 0.0
    if peak > 0:
        x = x / peak
    return x, int(fs)


def parse_name(path) -> dict:
    m = FNAME_RE.match(Path(path).stem)
    if not m:
        return {}
    return {"component": m.group("component").lower(), "rpm": float(m.group("rpm"))}


def normalize_component(name: str | None, cfg: dict) -> str | None:
    """Map a file-name component (e.g. 'pspump') onto a config key ('ps_pump')."""
    if not name:
        return None
    key = re.sub(r"[^a-z0-9]", "", name.lower())
    for k in cfg["pulleys"]:
        if re.sub(r"[^a-z0-9]", "", k.lower()) == key:
            return k
    return name


# ------------------------------------------------------------------------- spectra

def _nperseg(n: int, fs: int) -> int:
    want = 2 ** int(round(math.log2(fs / TARGET_RES_HZ)))
    return int(min(want, 2 ** int(math.floor(math.log2(max(n, 256))))))


def psd(x: np.ndarray, fs: int, nperseg: int | None = None):
    nperseg = nperseg or _nperseg(len(x), fs)
    f, p = signal.welch(x, fs, window="hann", nperseg=nperseg, noverlap=nperseg // 2,
                        detrend="constant", scaling="density")
    return f, p


def envelope(x: np.ndarray, fs: int, band) -> np.ndarray | None:
    lo, hi = float(band[0]), min(float(band[1]), 0.45 * fs)
    if lo >= hi:
        return None
    sos = signal.butter(4, [lo, hi], btype="bandpass", fs=fs, output="sos")
    y = signal.sosfiltfilt(sos, x)
    env = np.abs(signal.hilbert(y))
    return env - env.mean()


def envelope_spectrum(x, fs, band, nperseg=None):
    env = envelope(x, fs, band)
    if env is None:
        return None, None
    f, p = psd(env, fs, nperseg)
    keep = f <= ENV_MAX_HZ
    return f[keep], p[keep]


def whiten_db(p: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return (level dB, dB above local median baseline)."""
    db = 10.0 * np.log10(np.maximum(p, 1e-30))
    base = median_filter(db, size=BASELINE_BINS, mode="nearest")
    return db, db - base


def find_peaks_db(f, p, fmin=1.0, fmax=None, top=15, min_db=PEAK_MIN_DB):
    db, rel = whiten_db(p)
    fmax = fmax or f[-1]
    idx, _ = signal.find_peaks(rel, height=min_db, distance=2)
    idx = [i for i in idx if fmin <= f[i] <= fmax]
    idx.sort(key=lambda i: rel[i], reverse=True)
    out = []
    for i in idx[:top]:
        # parabolic interpolation on the dB curve for sub-bin frequency
        fi = f[i]
        if 0 < i < len(f) - 1:
            a, b, c = db[i - 1], db[i], db[i + 1]
            denom = a - 2 * b + c
            if denom != 0:
                fi = f[i] + 0.5 * (a - c) / denom * (f[1] - f[0])
        out.append({"hz": float(fi), "db": float(db[i]), "prom_db": float(rel[i])})
    return out


# ---------------------------------------------------------------------- RPM, match

def prominence_at(f, rel, hz) -> float:
    if hz <= f[0] or hz >= f[-1]:
        return 0.0
    df = f[1] - f[0]
    i = int(round(hz / df))
    lo, hi = max(i - 1, 0), min(i + 2, len(rel))
    return float(np.max(rel[lo:hi]))


def estimate_rpm(f, p, stated_rpm: float, cfg: dict, harmonics=(1, 2, 3, 4)) -> dict:
    """Find the RPM whose firing frequency (and harmonics) best matches PSD peaks."""
    eng = cfg["engine"]
    pct = cfg["analysis"]["rpm_search_pct"] / 100.0
    _, rel = whiten_db(p)
    grid = np.linspace(stated_rpm * (1 - pct), stated_rpm * (1 + pct), 801)
    scores = []
    for r in grid:
        f1 = firing_hz(r, eng["cylinders"], eng.get("strokes", 4))
        proms = [max(prominence_at(f, rel, f1 * h), 0.0) for h in harmonics]
        scores.append(sum(proms))
    scores = np.asarray(scores)
    best = int(np.argmax(scores))
    rpm = float(grid[best])
    f1 = firing_hz(rpm, eng["cylinders"], eng.get("strokes", 4))
    proms = [prominence_at(f, rel, f1 * h) for h in harmonics]
    trusted = max(proms) >= RPM_MIN_PROM_DB
    return {
        "stated_rpm": stated_rpm,
        "estimated_rpm": rpm if trusted else None,
        "rpm_used": rpm if trusted else stated_rpm,
        "trusted": bool(trusted),
        "firing_hz": f1,
        "harmonic_prom_db": proms,
    }


def match_peak(hz: float, lines, tol_pct: float, min_abs_hz: float):
    """All predicted lines whose (tolerance-widened) band contains hz, closest first."""
    hits = []
    for ln in lines:
        lo = ln["lo"] * (1 - tol_pct / 100.0) - min_abs_hz
        hi = ln["hi"] * (1 + tol_pct / 100.0) + min_abs_hz
        if lo <= hz <= hi:
            hits.append((abs(hz - ln["hz"]) / ln["hz"], ln))
    hits.sort(key=lambda t: t[0])
    return [ln for _, ln in hits]


def tag(ln) -> str:
    t = f"{ln['component']}: {ln['label']}"
    if ln["approx"]:
        t += " ~"
    if ln["placeholder"]:
        t += " *"
    return t


# ------------------------------------------------------------------------ analysis

@dataclass
class Result:
    path: str
    fs: int
    duration_s: float
    component: str | None
    rpm: dict
    lines: list
    psd_f: np.ndarray
    psd_p: np.ndarray
    env_f: np.ndarray | None
    env_p: np.ndarray | None
    psd_peaks: list = field(default_factory=list)
    env_peaks: list = field(default_factory=list)
    findings: list = field(default_factory=list)


def analyze(path, cfg: dict, rpm: float | None = None, component: str | None = None) -> Result:
    meta = parse_name(path)
    rpm = rpm or meta.get("rpm")
    if not rpm:
        raise SystemExit("RPM unknown: pass --rpm or name the file <component>_<rpm>rpm_<date>.wav")
    component = normalize_component(component or meta.get("component"), cfg)

    x, fs = load_wav(path)
    f, p = psd(x, fs)
    df = f[1] - f[0]
    rinfo = estimate_rpm(f, p, rpm, cfg)
    lines = predict(cfg, rinfo["rpm_used"])
    tol = cfg["analysis"]["match_tolerance_pct"]

    psd_peaks = find_peaks_db(f, p, fmin=5.0, fmax=0.95 * fs / 2, top=20)
    for pk in psd_peaks:
        pk["matches"] = match_peak(pk["hz"], lines, tol, 1.5 * df)

    ef, ep = envelope_spectrum(x, fs, cfg["analysis"]["envelope_band_hz"])
    env_peaks = []
    if ef is not None:
        env_peaks = find_peaks_db(ef, ep, fmin=2.0, fmax=ENV_MAX_HZ, top=15)
        for pk in env_peaks:
            pk["matches"] = match_peak(pk["hz"], lines, tol, 1.5 * (ef[1] - ef[0]))

    # Comb check for squeal candidates.
    _, rel = whiten_db(p)
    all_idx, _ = signal.find_peaks(rel, height=PEAK_MIN_DB, distance=2)
    all_hz = f[all_idx]
    spacings = [pk["hz"] for pk in env_peaks if pk["hz"] >= COMB_MIN_SPACING_HZ
                and pk["prom_db"] >= 10.0]
    for pk in psd_peaks:
        pk["comb"] = False
        for sp in spacings:
            w = max(2 * df, 0.01 * sp)
            if np.any(np.abs(all_hz - (pk["hz"] + sp)) < w) or \
               np.any(np.abs(all_hz - (pk["hz"] - sp)) < w):
                pk["comb"] = True
                pk["comb_spacing_hz"] = sp
                break

    res = Result(str(path), fs, len(x) / fs, component, rinfo, lines, f, p, ef, ep,
                 psd_peaks, env_peaks)
    res.findings = interpret(res, cfg)
    return res


def interpret(res: Result, cfg: dict) -> list[str]:
    out = []
    r = res.rpm
    if r["trusted"]:
        diff = 100.0 * (r["estimated_rpm"] - r["stated_rpm"]) / r["stated_rpm"]
        out.append(f"RPM from firing frequency: {r['estimated_rpm']:.0f} "
                   f"(stated {r['stated_rpm']:.0f}, {diff:+.1f} %). Predicted lines use the estimate.")
    else:
        out.append(f"Could not confirm RPM from the firing frequency "
                   f"(strongest harmonic {max(r['harmonic_prom_db']):.1f} dB above baseline). "
                   f"Using stated {r['stated_rpm']:.0f} RPM; line positions may be off by a few %.")

    # Bearing evidence: defect-frequency peaks in the envelope spectrum.
    defect_hits = {}
    for pk in res.env_peaks:
        for ln in pk["matches"]:
            if ln["kind"] in DEFECT_KINDS:
                # group 1x and 2x of the same defect on the same bearing
                bearing = ln["label"].split(" ")[0]
                key = (ln["component"], bearing, ln["kind"])
                defect_hits.setdefault(key, []).append((pk, ln))
                break
    strong, weak = [], []
    for (comp, bearing, kind), hits in defect_hits.items():
        best = max(h[0]["prom_db"] for h in hits)
        desc = ", ".join(f"{pk['hz']:.1f} Hz ({ln['label'].split(' ', 1)[1]}, {pk['prom_db']:.0f} dB)"
                         for pk, ln in sorted(hits, key=lambda h: h[0]["hz"]))
        flags = ("~" if hits[0][1]["approx"] else "") + ("*" if hits[0][1]["placeholder"] else "")
        item = (best, comp, f"{comp} {bearing} {kind}{' ' + flags if flags else ''}: {desc}")
        (strong if best >= BEARING_STRONG_DB else weak).append(item)
    for best, comp, text in sorted(strong, reverse=True):
        focus = " (probed component)" if res.component and comp == res.component else ""
        out.append(f"BEARING SUSPECT{focus}: envelope peaks match {text}. Confirm at a second "
                   f"RPM: a real defect line moves in proportion to RPM.")
    if weak:
        out.append("Weak possible defect matches (< %.0f dB, often coincidence): " % BEARING_STRONG_DB +
                   "; ".join(t for _, _, t in sorted(weak, reverse=True)))
    if not defect_hits and res.env_f is not None:
        out.append("No envelope peaks at bearing defect frequencies.")

    # Squeal: strong narrowband tone above squeal_min_hz that matches nothing.
    smin = cfg["analysis"]["squeal_min_hz"]
    squeal = [pk for pk in res.psd_peaks
              if pk["hz"] >= smin and pk["prom_db"] >= SQUEAL_MIN_DB and not pk["matches"]
              and not pk.get("comb")]
    if squeal:
        top = max(squeal, key=lambda k: k["prom_db"])
        out.append(f"SQUEAL: strong tone at {top['hz']:.0f} Hz ({top['prom_db']:.0f} dB above "
                   f"baseline) matches no rotating frequency -> likely belt stick-slip "
                   f"(check tension, glazing, alignment; try the water-spray test).")

    combs = sorted({round(pk["comb_spacing_hz"], 1) for pk in res.psd_peaks if pk.get("comb")
                    and pk["hz"] >= smin})
    if combs:
        out.append("High-frequency comb (peaks spaced at " + ", ".join(f"{c} Hz" for c in combs) +
                   ") = repetitive impacts ringing the housing. Check that spacing against the "
                   "envelope-spectrum matches above.")

    shaft_hits = sorted({tag(ln) for pk in res.psd_peaks for ln in pk["matches"][:1]
                         if ln["kind"] == "shaft" and not ln["label"].startswith("1x")})
    if shaft_hits:
        out.append("Shaft harmonics (2x/3x) present: " + "; ".join(shaft_hits) +
                   ". Strong 2x/3x can mean misalignment or looseness; 1x imbalance.")

    if not strong and not squeal:
        out.append("Nothing flagged: no defect-frequency envelope peaks and no unmatched tones. "
                   "Smooth broadband noise is what a healthy component sounds like.")
    return out


# --------------------------------------------------------------------------- plots

def _colors(lines):
    import matplotlib.pyplot as plt

    comps = list(dict.fromkeys(ln["component"] for ln in lines))
    cmap = plt.get_cmap("tab10")
    return {c: cmap(i % 10) for i, c in enumerate(comps)}


def _overlay(ax, lines, colors, xmax, kinds=None, components=None):
    seen = set()
    for ln in lines:
        if ln["hz"] > xmax:
            continue
        if kinds and ln["kind"] not in kinds:
            continue
        if components and ln["component"] not in components and ln["component"] != "engine":
            continue
        c = colors[ln["component"]]
        lo, hi = ln["lo"], ln["hi"]
        if hi - lo < xmax / 800:
            pad = xmax / 1600
            lo, hi = ln["hz"] - pad, ln["hz"] + pad
        label = ln["component"] if ln["component"] not in seen else None
        seen.add(ln["component"])
        ax.axvspan(lo, hi, color=c, alpha=0.35 if not ln["approx"] else 0.18,
                   lw=0, label=label)


def plot_result(res: Result, out_png, components=None, title=""):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    colors = _colors(res.lines)
    fig, axes = plt.subplots(4, 1, figsize=(12, 15))
    fig.suptitle(title, fontsize=12)

    x, fs = load_wav(res.path)
    nper = min(4096, len(x))
    sf, st, sxx = signal.spectrogram(x, fs, nperseg=nper, noverlap=nper * 3 // 4)
    keep = sf <= min(8000, fs / 2)
    ax = axes[0]
    ax.pcolormesh(st, sf[keep], 10 * np.log10(sxx[keep] + 1e-20), shading="auto", cmap="magma")
    ax.set_ylabel("Hz")
    ax.set_xlabel("s")
    ax.set_title("Spectrogram (0-8 kHz)")

    db = 10 * np.log10(np.maximum(res.psd_p, 1e-30))
    ax = axes[1]
    lowmax = 500.0
    m = res.psd_f <= lowmax
    ax.plot(res.psd_f[m], db[m], color="k", lw=0.8)
    _overlay(ax, res.lines, colors, lowmax, components=components)
    ax.set_xlim(0, lowmax)
    ax.set_title(f"PSD 0-{lowmax:.0f} Hz with predicted bands "
                 f"(RPM {res.rpm['rpm_used']:.0f}{'' if res.rpm['trusted'] else ' stated'})")
    ax.set_ylabel("dB")
    ax.legend(loc="upper right", fontsize=8, ncol=3)

    ax = axes[2]
    ax.plot(res.psd_f, db, color="k", lw=0.6)
    ax.set_xscale("log")
    ax.set_xlim(10, res.fs / 2)
    for pk in res.psd_peaks:
        col = "tab:red" if (not pk["matches"] and not pk.get("comb")
                            and pk["hz"] >= 1000) else "tab:blue"
        ax.plot(pk["hz"], pk["db"], "v", color=col, ms=5)
    ax.set_title("PSD full range (red = unmatched tone >= 1 kHz, squeal candidate)")
    ax.set_ylabel("dB")
    ax.set_xlabel("Hz")

    ax = axes[3]
    if res.env_f is not None:
        edb = 10 * np.log10(np.maximum(res.env_p, 1e-30))
        emax = 400.0
        m = res.env_f <= emax
        ax.plot(res.env_f[m], edb[m], color="k", lw=0.8)
        _overlay(ax, res.lines, colors, emax, kinds=set(DEFECT_KINDS) | {"shaft"},
                 components=components)
        ax.set_xlim(0, emax)
        ax.legend(loc="upper right", fontsize=8, ncol=3)
    ax.set_title("Envelope spectrum (bearing view): defect + shaft bands")
    ax.set_xlabel("Hz")
    ax.set_ylabel("dB")

    fig.tight_layout()
    fig.savefig(out_png, dpi=110)
    plt.close(fig)


# ------------------------------------------------------------------------- compare

def compare(cur: Result, base: Result, out_png, title=""):
    """Compare two recordings on an order axis (frequency / crank rate) so a small RPM
    difference between them doesn't smear the comparison."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    def orders(res, f, p, omax):
        fc = res.rpm["rpm_used"] / 60.0
        o = f / fc
        grid = np.linspace(0, omax, 4000)
        return grid, np.interp(grid, o, 10 * np.log10(np.maximum(p, 1e-30)))

    out = {"psd": [], "env": []}
    fig, axes = plt.subplots(2, 1, figsize=(12, 8))
    fig.suptitle(title)
    pairs = [("psd", cur.psd_f, cur.psd_p, base.psd_f, base.psd_p, 40.0),
             ("env", cur.env_f, cur.env_p, base.env_f, base.env_p, 40.0)]
    for ax, (key, cf, cp, bf, bp, omax) in zip(axes, pairs):
        if cf is None or bf is None:
            continue
        g, cdb = orders(cur, cf, cp, omax)
        _, bdb = orders(base, bf, bp, omax)
        diff = median_filter(cdb - bdb, size=5)
        ax.plot(g, diff, lw=0.8)
        ax.axhline(0, color="k", lw=0.5)
        ax.set_xlabel("order (x crank rate)")
        ax.set_ylabel("dB change vs baseline")
        ax.set_title("PSD" if key == "psd" else "Envelope spectrum")
        idx, _ = signal.find_peaks(diff, height=6.0, distance=20)
        idx = sorted(idx, key=lambda i: diff[i], reverse=True)[:10]
        fc = cur.rpm["rpm_used"] / 60.0
        for i in idx:
            out[key].append({"order": float(g[i]), "hz_now": float(g[i] * fc),
                             "delta_db": float(diff[i])})
            ax.annotate(f"{g[i]:.2f}x", (g[i], diff[i]), fontsize=7)
    fig.tight_layout()
    fig.savefig(out_png, dpi=110)
    plt.close(fig)
    return out


# -------------------------------------------------------------------------- report

def report_md(res: Result, cfg: dict, png_name: str, cmp=None, base_path=None) -> str:
    r = res.rpm
    L = [f"# Analysis: {Path(res.path).name}", "",
         f"- Vehicle: {config_mod.vehicle_label()} (config `{cfg.get('_source', '?')}`)",
         f"- Component probed: {res.component or 'unknown'}",
         f"- Sample rate {res.fs} Hz, {res.duration_s:.1f} s",
         f"- Stated RPM {r['stated_rpm']:.0f}; estimated "
         f"{'%.0f' % r['estimated_rpm'] if r['trusted'] else 'n/a'}; used {r['rpm_used']:.0f}",
         f"- Envelope band {cfg['analysis']['envelope_band_hz']} Hz", "",
         f"![analysis]({png_name})", "", "## Findings", ""]
    L += [f"- {s}" for s in res.findings]
    L += ["", "## Strongest PSD peaks", "", "| Hz | dB above baseline | matches |", "|---:|---:|---|"]
    for pk in res.psd_peaks:
        mt = "; ".join(tag(ln) for ln in pk["matches"][:3]) or "-"
        L.append(f"| {pk['hz']:.1f} | {pk['prom_db']:.1f} | {mt} |")
    L += ["", "## Strongest envelope-spectrum peaks", "", "| Hz | dB above baseline | matches |",
          "|---:|---:|---|"]
    for pk in res.env_peaks:
        mt = "; ".join(tag(ln) for ln in pk["matches"][:3]) or "-"
        L.append(f"| {pk['hz']:.1f} | {pk['prom_db']:.1f} | {mt} |")
    if cmp is not None:
        L += ["", f"## Change vs baseline `{Path(base_path).name}`", "",
              "Compared on an order axis (frequency / crank rate), so small RPM differences cancel.", "",
              "| spectrum | order | Hz now | +dB |", "|---|---:|---:|---:|"]
        for key in ("psd", "env"):
            for row in cmp[key]:
                L.append(f"| {key} | {row['order']:.2f} | {row['hz_now']:.1f} | {row['delta_db']:.1f} |")
        if not (cmp["psd"] or cmp["env"]):
            L.append("| - | - | - | nothing grew by 6 dB or more |")
    L += ["", "`~` approximate geometry, `*` depends on a placeholder measurement."]
    return "\n".join(L) + "\n"


# ----------------------------------------------------------------------------- CLI

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("wav")
    ap.add_argument("--rpm", type=float, help="stated RPM (default: from file name)")
    ap.add_argument("--component", help="probed component (default: from file name)")
    ap.add_argument("--config", help="vehicle YAML")
    ap.add_argument("--compare", metavar="BASELINE_WAV", help="baseline recording to compare against")
    ap.add_argument("--baseline-rpm", type=float, help="baseline RPM (default: from its file name)")
    ap.add_argument("--only", nargs="+", help="overlay only these components in plots")
    ap.add_argument("--out", help="output directory (default: next to the WAV)")
    a = ap.parse_args(argv)

    cfg = config_mod.load(a.config)
    wav = Path(a.wav)
    outdir = Path(a.out) if a.out else wav.parent
    outdir.mkdir(parents=True, exist_ok=True)

    res = analyze(wav, cfg, a.rpm, a.component)
    title = f"{config_mod.vehicle_label()} - {wav.name}"
    png = outdir / f"{wav.stem}_analysis.png"
    only = a.only or ([res.component] if res.component in cfg["pulleys"] else None)
    plot_result(res, png, components=only, title=title)

    cmp = None
    if a.compare:
        base = analyze(Path(a.compare), cfg, a.baseline_rpm, res.component)
        cmp = compare(res, base, outdir / f"{wav.stem}_compare.png",
                      title=f"{wav.name} vs {Path(a.compare).name}")

    md = report_md(res, cfg, png.name, cmp, a.compare)
    rep = outdir / f"{wav.stem}_report.md"
    rep.write_text(md)
    print("\n".join(f"- {s}" for s in res.findings))
    print(f"\nwrote {png}\nwrote {rep}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
