import pytest

from belt_acoustics import analyze as an
from belt_acoustics import config as config_mod
from belt_acoustics.physics import predict

from synth import make, write

STATED = 1500.0
TRUE = 1500.0 * 1.04  # real engine 4 % faster than the driver thought


@pytest.fixture(scope="module")
def cfg():
    return config_mod.load(config_mod.EXAMPLE)


def alt_bpfo(cfg, rpm):
    return next(ln for ln in predict(cfg, rpm)
                if ln["component"] == "alternator" and ln["label"] == "drive_end BPFO")


def test_rpm_estimate_and_bearing_detection(tmp_path, cfg):
    true_bpfo = alt_bpfo(cfg, TRUE)["hz"] * 0.99           # 1 % belt slip
    wav = tmp_path / "alternator_1500rpm_test.wav"
    write(wav, make(cfg, TRUE, defect_hz=true_bpfo, seed=7))

    res = an.analyze(wav, cfg)
    assert res.rpm["trusted"]
    assert abs(res.rpm["estimated_rpm"] - TRUE) / TRUE < 0.02
    assert res.component == "alternator"

    hit = [pk for pk in res.env_peaks
           if any(ln["component"] == "alternator" and ln["label"] == "drive_end BPFO"
                  for ln in pk["matches"])]
    assert hit, f"BPFO not matched; env peaks: {[round(p['hz'], 1) for p in res.env_peaks]}"
    assert any("BEARING SUSPECT (probed component)" in s and "drive_end BPFO" in s
               for s in res.findings)
    assert not any(s.startswith("SQUEAL") for s in res.findings)


def test_squeal_flag(tmp_path, cfg):
    wav = tmp_path / "ps_pump_1500rpm_test.wav"
    write(wav, make(cfg, STATED, squeal_hz=2700, seed=8))
    res = an.analyze(wav, cfg)
    assert any(s.startswith("SQUEAL") and "2700 Hz" in s for s in res.findings)
    assert not any("BEARING SUSPECT" in s for s in res.findings)


def test_healthy_flags_nothing(tmp_path, cfg):
    wav = tmp_path / "alternator_1500rpm_ok.wav"
    write(wav, make(cfg, STATED, seed=9))
    res = an.analyze(wav, cfg)
    assert not any("BEARING SUSPECT" in s or s.startswith("SQUEAL") for s in res.findings)


def test_cli_outputs_and_compare(tmp_path, cfg):
    base = tmp_path / "alternator_1500rpm_base.wav"
    now = tmp_path / "alternator_1550rpm_now.wav"
    write(base, make(cfg, 1500, seed=10))
    write(now, make(cfg, 1550, defect_hz=alt_bpfo(cfg, 1550)["hz"], seed=11))
    assert an.main([str(now), "--compare", str(base), "--config", str(config_mod.EXAMPLE)]) == 0
    for suffix in ("_analysis.png", "_report.md", "_compare.png"):
        assert (tmp_path / f"{now.stem}{suffix}").exists()
    md = (tmp_path / f"{now.stem}_report.md").read_text()
    assert "Change vs baseline" in md


def test_parse_name():
    assert an.parse_name("pspump_1500rpm_2026-12-07.wav") == {"component": "pspump", "rpm": 1500.0}
    assert an.parse_name("random.wav") == {}
