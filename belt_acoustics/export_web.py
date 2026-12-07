"""Export a resolved vehicle config as JSON for the phone page, and regenerate the
golden test vectors used to check that web/physics.js matches physics.py.

    python -m belt_acoustics.export_web                  # -> web/vehicle.json (gitignored)
    python -m belt_acoustics.export_web --out my.json
    python -m belt_acoustics.export_web --golden         # -> tests/golden.json + web/example-config.json

On the phone page, use "Load config" to pick the exported JSON. It is kept in the
browser's local storage and never uploaded anywhere.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from . import config as config_mod
from .physics import predict

GOLDEN_RPMS = [650, 700, 1000, 1500, 2500, 3200]


def resolved_json(cfg: dict, label: str | None = None) -> dict:
    out = {k: v for k, v in cfg.items() if not k.startswith("_")}
    out["label"] = label if label is not None else config_mod.vehicle_label()
    return out


def write_golden() -> None:
    cfg = config_mod.load(config_mod.EXAMPLE)
    # Example config only, generic label: safe to commit.
    rj = resolved_json(cfg, label="Example vehicle")
    golden = {"config": rj, "cases": [{"rpm": r, "lines": predict(cfg, r)} for r in GOLDEN_RPMS]}
    (config_mod.ROOT / "tests" / "golden.json").write_text(json.dumps(golden, indent=1) + "\n")
    (config_mod.ROOT / "web" / "example-config.json").write_text(json.dumps(rj, indent=1) + "\n")
    print("wrote tests/golden.json and web/example-config.json")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", help="vehicle YAML")
    ap.add_argument("--out", default=str(config_mod.ROOT / "web" / "vehicle.json"))
    ap.add_argument("--golden", action="store_true", help="regenerate golden test vectors")
    a = ap.parse_args(argv)
    if a.golden:
        write_golden()
        return 0
    cfg = config_mod.load(a.config)
    Path(a.out).write_text(json.dumps(resolved_json(cfg), indent=1) + "\n")
    print(f"wrote {a.out} (keep it private; load it on the phone page)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
