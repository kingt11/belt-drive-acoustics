"""Export vehicle configs as JSON for the phone page, and regenerate test vectors.

    python -m belt_acoustics.export_web                  # your config -> web/vehicle.json (gitignored)
    python -m belt_acoustics.export_web --out my.json
    python -m belt_acoustics.export_web --web-assets     # regenerate committed page assets + golden

``--web-assets`` writes (all committed, checked by tests/test_web_parity.py):
  web/profiles/site.json      config/profiles/site.yaml, the page's default profile
  web/profiles/example.json   config/vehicle.example.yaml
  web/bearings.json           config/bearings.yaml (bearing picker in the page editor)
  tests/golden.json           physics + config-resolution vectors for the JS parity test

Run it after editing any of those YAML files.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import yaml

from . import config as config_mod
from .physics import predict

GOLDEN_RPMS = [650, 700, 1000, 1500, 2500, 3200]
SITE = config_mod.CONFIG_DIR / "profiles" / "site.yaml"
PROFILES = {  # web file name -> (yaml path, label shown in the page)
    "site": (SITE, "Default profile"),
    "example": (config_mod.EXAMPLE, "Generic example"),
}


def resolved_json(cfg: dict, label: str | None = None) -> dict:
    out = {k: v for k, v in cfg.items() if not k.startswith("_")}
    out["label"] = label if label is not None else config_mod.vehicle_label()
    return out


def _dump(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=1) + "\n")


def web_assets() -> dict:
    """Everything --web-assets writes, as {relative path: object}."""
    catalog = config_mod.load_bearing_catalog()
    out = {"web/bearings.json": catalog}
    raws, resolved = {}, {}
    for name, (path, label) in PROFILES.items():
        raw = yaml.safe_load(path.read_text())
        raws[name] = raw
        resolved[name] = resolved_json(config_mod.resolve(raw, catalog), label=label)
        out[f"web/profiles/{name}.json"] = resolved[name]
    ex = config_mod.resolve(raws["example"], catalog)
    out["tests/golden.json"] = {
        "config": resolved["example"],
        "cases": [{"rpm": r, "lines": predict(ex, r)} for r in GOLDEN_RPMS],
        "resolve_cases": [{"name": n, "raw": raws[n], "resolved": {k: v for k, v in resolved[n].items()
                                                                   if k != "label"}}
                          for n in PROFILES],
    }
    return out


def write_web_assets() -> None:
    for rel, obj in web_assets().items():
        _dump(config_mod.ROOT / rel, obj)
        print(f"wrote {rel}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", help="vehicle YAML or JSON")
    ap.add_argument("--out", default=str(config_mod.ROOT / "web" / "vehicle.json"))
    ap.add_argument("--web-assets", action="store_true", help="regenerate committed page assets + golden")
    a = ap.parse_args(argv)
    if a.web_assets:
        write_web_assets()
        return 0
    cfg = config_mod.load(a.config)
    _dump(Path(a.out), resolved_json(cfg))
    print(f"wrote {a.out} (load it on the phone page with 'Load JSON')")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
