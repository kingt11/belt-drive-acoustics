"""RPM -> table of predicted frequencies.

    python -m belt_acoustics.calc --rpm 700 1500 2500
    python -m belt_acoustics.calc --rpm 1500 --format csv > lines.csv
    python -m belt_acoustics.calc --rpm 700 --component alternator ps_pump
"""

from __future__ import annotations

import argparse
import csv
import sys

from . import config as config_mod
from .physics import predict

FLAG_LEGEND = "Flags: `~` approximate (rule-of-thumb or unverified bearing geometry), " \
              "`*` depends on a placeholder measurement."


def flags(line: dict) -> str:
    return ("~" if line["approx"] else "") + ("*" if line["placeholder"] else "")


def fmt_band(line: dict) -> str:
    if abs(line["hi"] - line["lo"]) < 1e-9:
        return ""
    return f"{line['lo']:.1f}-{line['hi']:.1f}"


def markdown(cfg: dict, rpms, components=None) -> str:
    out = [f"# Predicted frequencies - {config_mod.vehicle_label()}",
           f"Config: `{cfg.get('_source', '?')}`. Slip band {cfg['slip_band_pct']} %.", "",
           FLAG_LEGEND, ""]
    for rpm in rpms:
        out += [f"## {rpm:g} RPM", "",
                "| component | line | Hz | band (Hz) | flags |",
                "|---|---|---:|---|---|"]
        for ln in predict(cfg, rpm):
            if components and ln["component"] not in components:
                continue
            out.append(f"| {ln['component']} | {ln['label']} | {ln['hz']:.2f} | "
                       f"{fmt_band(ln)} | {flags(ln)} |")
        out.append("")
    return "\n".join(out)


def write_csv(cfg: dict, rpms, fh, components=None) -> None:
    w = csv.writer(fh)
    w.writerow(["rpm", "component", "kind", "label", "hz", "lo", "hi", "approx", "placeholder"])
    for rpm in rpms:
        for ln in predict(cfg, rpm):
            if components and ln["component"] not in components:
                continue
            w.writerow([rpm, ln["component"], ln["kind"], ln["label"], f"{ln['hz']:.4f}",
                        f"{ln['lo']:.4f}", f"{ln['hi']:.4f}", int(ln["approx"]),
                        int(ln["placeholder"])])


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--rpm", type=float, nargs="+", default=[700, 1500, 2500])
    ap.add_argument("--config", help="vehicle YAML (default: VEHICLE_CONFIG / config/vehicle.yaml)")
    ap.add_argument("--format", choices=["md", "csv"], default="md")
    ap.add_argument("--component", nargs="+", help="only these components")
    a = ap.parse_args(argv)
    cfg = config_mod.load(a.config)
    if a.format == "csv":
        write_csv(cfg, a.rpm, sys.stdout, a.component)
    else:
        print(markdown(cfg, a.rpm, a.component))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
