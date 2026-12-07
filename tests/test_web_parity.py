import json
import shutil
import subprocess
from pathlib import Path

import pytest

from belt_acoustics import config as config_mod
from belt_acoustics.export_web import GOLDEN_RPMS, web_assets
from belt_acoustics.physics import predict

HERE = Path(__file__).resolve().parent


def test_web_assets_are_current():
    """Committed page assets and golden.json must match the YAML and physics.py now.
    Fix: python -m belt_acoustics.export_web --web-assets"""
    for rel, obj in web_assets().items():
        on_disk = json.loads((HERE.parent / rel).read_text())
        assert on_disk == json.loads(json.dumps(obj)), f"{rel} is stale: run export_web --web-assets"
    golden = json.loads((HERE / "golden.json").read_text())
    assert [c["rpm"] for c in golden["cases"]] == GOLDEN_RPMS


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_js_parity():
    r = subprocess.run(["node", str(HERE / "test_parity.cjs")], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_js_analysis_on_synthetic(tmp_path):
    from synth import make, write

    cfg = config_mod.load(config_mod.EXAMPLE)
    true_rpm = 1500 * 1.03
    bpfo = next(ln for ln in predict(cfg, true_rpm)
                if ln["component"] == "alternator" and ln["label"] == "drive_end BPFO")["hz"]
    write(tmp_path / "alternator_1500rpm_bad.wav", make(cfg, true_rpm, defect_hz=bpfo * 0.99, seed=2))
    write(tmp_path / "pspump_1500rpm_squeal.wav", make(cfg, 1500, squeal_hz=2700, seed=3))
    write(tmp_path / "alternator_1500rpm_ok.wav", make(cfg, 1500, seed=4))
    r = subprocess.run(["node", str(HERE / "analyze_js_cli.cjs"), str(HERE.parent / "web" / "profiles" / "example.json"),
                        *sorted(str(p) for p in tmp_path.glob("*.wav"))],
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)

    bad = out["alternator_1500rpm_bad.wav"]
    assert abs(bad["rpm"]["estimated_rpm"] - true_rpm) / true_rpm < 0.02
    assert any("BEARING SUSPECT (probed component)" in s and "drive_end BPFO" in s for s in bad["findings"])
    assert not any(s.startswith("SQUEAL") for s in bad["findings"])

    sq = out["pspump_1500rpm_squeal.wav"]["findings"]
    assert any(s.startswith("SQUEAL") and "2700 Hz" in s for s in sq)

    ok = out["alternator_1500rpm_ok.wav"]["findings"]
    assert not any("BEARING SUSPECT" in s or s.startswith("SQUEAL") for s in ok)
