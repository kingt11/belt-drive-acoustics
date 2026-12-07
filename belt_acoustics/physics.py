"""Frequency predictions for a belt-driven accessory drive.

Pure functions only. ``web/physics.js`` is a line-for-line port of this file, and
``tests/golden.json`` checks that the two give identical results. If you change a
formula here, change it there too and regenerate the golden file
(``python -m belt_acoustics.export_web --web-assets``).

All functions take a *resolved* config (see ``config.resolve``): plain dicts,
bearing geometry already looked up, so the same JSON drives Python and JS.
"""

from __future__ import annotations

import math

# Harmonics drawn for each kind of line.
SHAFT_HARMONICS = (1, 2, 3)
DEFECT_HARMONICS = (1, 2)
BELT_HARMONICS = (1, 2, 3)
FIRING_HARMONICS = (1, 2, 3, 4)

# Rule-of-thumb factors when only the ball count is known.
APPROX_BPFO = 0.4
APPROX_BPFI = 0.6


def crank_hz(rpm: float) -> float:
    return rpm / 60.0


def pulley_hz(rpm: float, d_crank: float, d_pulley: float) -> float:
    """Ideal (no-slip) shaft rate of a driven pulley."""
    return crank_hz(rpm) * d_crank / d_pulley


def belt_pass_hz(rpm: float, d_crank: float, belt_len: float) -> float:
    """Once-per-belt-revolution rate. Belt moves at the crank pulley surface speed."""
    v = math.pi * d_crank * crank_hz(rpm)
    return v / belt_len


def firing_hz(rpm: float, cylinders: int, strokes: int = 4) -> float:
    """Combustion events per second: cylinders fire once per (strokes/2) revolutions."""
    return crank_hz(rpm) * cylinders / (strokes / 2.0)


def bearing_defects(fr: float, n: int, d: float, D: float, contact_deg: float = 0.0) -> dict:
    """Classic rolling-element defect frequencies for shaft rate ``fr`` (Hz)."""
    r = (d / D) * math.cos(math.radians(contact_deg))
    return {
        "BPFO": (n / 2.0) * fr * (1.0 - r),
        "BPFI": (n / 2.0) * fr * (1.0 + r),
        "BSF": (D / (2.0 * d)) * fr * (1.0 - r * r),
        "FTF": (fr / 2.0) * (1.0 - r),
    }


def bearing_defects_approx(fr: float, n: int) -> dict:
    return {"BPFO": APPROX_BPFO * n * fr, "BPFI": APPROX_BPFI * n * fr}


def harmonic_label(base: str, h: int) -> str:
    """'shaft speed' -> 'shaft speed' (h=1), 'shaft speed ×2 (harmonic)' (h=2)."""
    return base if h == 1 else f"{base} ×{h} (harmonic)"


def _line(component, kind, label, hz, band, approx=False, placeholder=False, harmonic=1):
    lo_pct, hi_pct = band
    return {
        "component": component,
        "kind": kind,
        "label": label,
        "harmonic": harmonic,
        "hz": hz,
        "lo": hz * (1.0 + lo_pct / 100.0),
        "hi": hz * (1.0 + hi_pct / 100.0),
        "approx": bool(approx),
        "placeholder": bool(placeholder),
    }


def predict(cfg: dict, rpm: float) -> list[dict]:
    """Every predicted line for one RPM, in a fixed order (needed for JS parity).

    Each line: component, kind, label, harmonic (1 = fundamental), hz, lo, hi (band edges),
    approx, placeholder.
    """
    lines: list[dict] = []
    pulleys = cfg["pulleys"]
    driver_name = next(name for name, p in pulleys.items() if p.get("driver"))
    drv = pulleys[driver_name]
    d_crank = drv["dia_mm"]
    drv_ph = bool(drv.get("placeholder"))
    slip = tuple(cfg.get("slip_band_pct", [-3.0, 0.0]))
    none = (0.0, 0.0)

    eng = cfg["engine"]
    fire = firing_hz(rpm, eng["cylinders"], eng.get("strokes", 4))
    per_rev = eng["cylinders"] / (eng.get("strokes", 4) / 2.0)
    for h in FIRING_HARMONICS:
        lines.append(_line("engine", "firing", harmonic_label(f"firing ({per_rev:g} per rev)", h),
                           fire * h, none, harmonic=h))

    fc = crank_hz(rpm)
    for h in SHAFT_HARMONICS:
        lines.append(_line(driver_name, "shaft", harmonic_label("shaft speed", h), fc * h, none,
                           placeholder=False, harmonic=h))

    belt = cfg["belt"]
    fb = belt_pass_hz(rpm, d_crank, belt["length_mm"])
    belt_ph = drv_ph or bool(belt.get("placeholder"))
    for h in BELT_HARMONICS:
        lines.append(_line("belt", "belt_pass", harmonic_label("belt pass", h), fb * h, none,
                           placeholder=belt_ph, harmonic=h))

    for name, p in pulleys.items():
        if name == driver_name:
            fr_bearing_band = none
            fr = fc
            ph = False
        else:
            fr = pulley_hz(rpm, d_crank, p["dia_mm"])
            fr_bearing_band = slip
            ph = drv_ph or bool(p.get("placeholder"))
            for h in SHAFT_HARMONICS:
                lines.append(_line(name, "shaft", harmonic_label("shaft speed", h), fr * h, slip,
                                   placeholder=ph, harmonic=h))
        for b in p.get("bearings", []) or []:
            bname = b.get("name", "bearing")
            n = b.get("n")
            if not n:
                continue
            if b.get("ball_dia_mm") and b.get("pitch_dia_mm"):
                defs = bearing_defects(fr, n, b["ball_dia_mm"], b["pitch_dia_mm"],
                                       b.get("contact_deg", 0.0))
                approx = not b.get("verified", False)
            else:
                defs = bearing_defects_approx(fr, n)
                approx = True
            for key, f in defs.items():
                harmonics = DEFECT_HARMONICS if key in ("BPFO", "BPFI", "BSF") else (1,)
                for h in harmonics:
                    lab = harmonic_label(f"{bname} {key}", h)
                    lines.append(_line(name, key, lab, f * h, fr_bearing_band,
                                       approx=approx, placeholder=ph, harmonic=h))
    return lines
