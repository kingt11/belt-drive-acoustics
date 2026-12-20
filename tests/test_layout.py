"""Profile layouts (the "Where to probe" graphic) must only reference real pulleys."""

import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from belt_acoustics import config as config_mod

SITE = config_mod.CONFIG_DIR / "profiles" / "site.yaml"


def test_site_layout_matches_pulleys():
    raw = yaml.safe_load(SITE.read_text())
    lay, pulleys = raw["layout"], raw["pulleys"]
    assert set(lay["belt"]) == set(lay["parts"]), "belt order and parts must list the same pulleys"
    assert set(lay["parts"]) == set(pulleys), "every pulley needs a position, and only pulleys"
    for k, p in lay["parts"].items():
        assert p["wrap"] in ("cw", "ccw"), k
        assert 0 < p["x"] < 360 and 0 < p["y"] < 300 and p["r"] > 0, k
    assert lay["fan"]["part"] in pulleys
    for dot in lay["probe"]:
        assert dot["part"] is None or dot["part"] in pulleys, dot["title"]
    assert sorted(d["n"] for d in lay["probe"]) == list(range(1, len(lay["probe"]) + 1))
    assert pulleys["crank"].get("driver")
    assert lay["parts"]["crank"]["wrap"] == "cw", "crank turns clockwise seen from the front"


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_belt_drawing_is_tangent():
    r = subprocess.run(["node", str(Path(__file__).parent / "layout_check.cjs")], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
