"""Load the vehicle config, look up bearing geometry, and resolve it to plain JSON.

Lookup order for the vehicle config:
  1. explicit path (``--config``)
  2. ``VEHICLE_CONFIG`` env var (``.env`` is loaded if python-dotenv is installed)
  3. ``config/vehicle.yaml`` (your measurements; committed, no personal info)
  4. ``config/vehicle.example.yaml`` (generic numbers, with a warning)
"""

from __future__ import annotations

import copy
import os
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT / "config"
EXAMPLE = CONFIG_DIR / "vehicle.example.yaml"
LOCAL = CONFIG_DIR / "vehicle.yaml"
BEARINGS = CONFIG_DIR / "bearings.yaml"

try:  # optional
    from dotenv import load_dotenv

    load_dotenv(ROOT / ".env")
except ImportError:  # pragma: no cover
    pass


class ConfigError(ValueError):
    pass


def vehicle_label() -> str:
    label = os.environ.get("VEHICLE_LABEL", "").strip()
    engine = os.environ.get("VEHICLE_ENGINE", "").strip()
    return " - ".join(x for x in (label, engine) if x) or "vehicle"


def find_config(path: str | os.PathLike | None = None) -> Path:
    if path:
        return Path(path)
    env = os.environ.get("VEHICLE_CONFIG")
    if env:
        p = Path(env)
        return p if p.is_absolute() else ROOT / p
    if LOCAL.exists():
        return LOCAL
    print(f"warning: no config/vehicle.yaml, using generic {EXAMPLE.name}", file=sys.stderr)
    return EXAMPLE


def load_bearing_catalog(path: Path = BEARINGS) -> dict:
    with open(path) as f:
        return {str(k): v for k, v in (yaml.safe_load(f) or {}).items()}


def resolve(raw: dict, catalog: dict | None = None) -> dict:
    """Validate a raw vehicle config and fill in bearing geometry.

    Returns a JSON-serializable dict consumed by physics.predict (Python and JS).
    """
    catalog = load_bearing_catalog() if catalog is None else catalog
    cfg = copy.deepcopy(raw)

    for key in ("engine", "belt", "pulleys"):
        if key not in cfg:
            raise ConfigError(f"config is missing '{key}'")
    if not cfg["engine"].get("cylinders"):
        raise ConfigError("engine.cylinders is required")
    if not cfg["belt"].get("length_mm"):
        raise ConfigError("belt.length_mm is required")

    drivers = [n for n, p in cfg["pulleys"].items() if p.get("driver")]
    if len(drivers) != 1:
        raise ConfigError(f"exactly one pulley needs driver: true (found {drivers})")

    for name, p in cfg["pulleys"].items():
        if not p.get("dia_mm") or p["dia_mm"] <= 0:
            raise ConfigError(f"pulleys.{name}.dia_mm must be a positive number")
        resolved = []
        for b in p.get("bearings", []) or []:
            b = dict(b)
            des = b.get("designation")
            if des is not None:
                des = str(des)
                b["designation"] = des
                if des not in catalog:
                    raise ConfigError(
                        f"pulleys.{name}: bearing '{des}' not in bearings.yaml; add it or give n/ball_dia_mm")
                cat = catalog[des]
                for k in ("n", "ball_dia_mm", "contact_deg"):
                    b.setdefault(k, cat.get(k))
                pitch = cat.get("pitch_dia_mm") or (cat["bore_mm"] + cat["od_mm"]) / 2.0
                b.setdefault("pitch_dia_mm", pitch)
                b.setdefault("verified", bool(cat.get("verified", False)))
                b.setdefault("source", cat.get("source", ""))
            else:
                # Explicit geometry given by the user counts as verified only if they say so.
                b.setdefault("verified", False)
            b.setdefault("contact_deg", 0.0)
            if b.get("contact_deg") is None:
                b["contact_deg"] = 0.0
            resolved.append(b)
        p["bearings"] = resolved

    cfg.setdefault("slip_band_pct", [-3.0, 0.0])
    a = cfg.setdefault("analysis", {})
    a.setdefault("envelope_band_hz", [2000, 8000])
    a.setdefault("match_tolerance_pct", 2.0)
    a.setdefault("squeal_min_hz", 1000)
    a.setdefault("rpm_search_pct", 20)
    return cfg


def load(path: str | os.PathLike | None = None) -> dict:
    p = find_config(path)
    with open(p) as f:
        raw = yaml.safe_load(f)
    cfg = resolve(raw)
    cfg["_source"] = p.name
    return cfg
