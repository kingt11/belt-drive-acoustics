"""Pulley calibration on synthetic engines whose true PS-pump size differs from the config.

These check the fitting logic and, more importantly, that it refuses to call a fit
confident from noise, a fixed tone, a neighbouring pulley or a single speed. They can't
show that real recordings contain usable shaft lines: only a real session can.
"""

import pytest

from belt_acoustics import analyze as an
from belt_acoustics import calibrate as cal
from belt_acoustics import config as config_mod
from belt_acoustics.physics import crank_hz

from synth import make, write

TRUE_DIA = 135 * 0.95          # configured 135 mm; the "real" pulley is 5 % smaller
SPEEDS = (800, 1500, 2500)


@pytest.fixture(scope="module")
def cfg():
    return config_mod.load(config_mod.EXAMPLE)


def shaft(q, amps=(0.03, 0.02, 0.015)):
    return lambda rpm: [(h * q * crank_hz(rpm), a) for h, a in zip((1, 2, 3), amps)]


def fit(tmp_path, cfg, tones, speeds=SPEEDS, seed=0, comp="pspump"):
    res = []
    for k, rpm in enumerate(speeds):
        p = tmp_path / f"{comp}_{rpm}rpm_2026-12-22_{seed}.wav"
        write(p, make(cfg, rpm, tones=tones(rpm), seed=seed + k))
        res.append(an.analyze(p, cfg))
    out = cal.calibrate(res, cfg)
    return {p["component"]: p for p in out["pulleys"]}, out


@pytest.mark.parametrize("seed", [1, 40])
def test_recovers_true_size(tmp_path, cfg, seed):
    p, _ = fit(tmp_path, cfg, shaft(165 / TRUE_DIA), seed=seed)
    ps = p["ps_pump"]
    assert ps["verdict"] == "confident"
    assert abs(ps["suggested_dia_mm"] - TRUE_DIA) / TRUE_DIA < 0.01
    assert ps["speeds_with_evidence"] == 3
    for other in ("water_pump", "alternator", "idler"):     # never probed
        assert p[other]["verdict"] == "not recorded"


def test_noise_gives_no_evidence(tmp_path, cfg):
    p, _ = fit(tmp_path, cfg, lambda rpm: [], seed=5)
    assert p["ps_pump"]["verdict"] == "no evidence"
    assert p["ps_pump"]["suggested_dia_mm"] is None


def test_fixed_tone_is_not_confident(tmp_path, cfg):
    p, _ = fit(tmp_path, cfg, lambda rpm: [(47.0, 0.03), (94.0, 0.02), (141.0, 0.01)], seed=6)
    assert p["ps_pump"]["verdict"] != "confident"


def test_neighbouring_pulley_is_flagged(tmp_path, cfg):
    p, _ = fit(tmp_path, cfg, shaft(165 / 150), seed=7)          # water pump's lines only
    ps = p["ps_pump"]
    assert ps["verdict"] != "confident"
    assert any("water_pump" in n for n in ps["notes"])


def test_one_speed_is_tentative(tmp_path, cfg):
    p, _ = fit(tmp_path, cfg, shaft(165 / TRUE_DIA), speeds=(1500,), seed=8)
    assert p["ps_pump"]["verdict"] == "tentative"
    assert any("two or more speeds" in n for n in p["ps_pump"]["notes"])


def test_report_suggests_only_confident(tmp_path, cfg):
    _, out = fit(tmp_path, cfg, shaft(165 / TRUE_DIA), seed=9)
    md = cal.report_md(out)
    assert "Suggested config change" in md and "ps_pump:" in md.split("Suggested config change")[1]
    _, out = fit(tmp_path, cfg, shaft(165 / TRUE_DIA), speeds=(1500,), seed=10)
    assert "Suggested config change" not in cal.report_md(out)


def test_cli(tmp_path, cfg):
    for k, rpm in enumerate(SPEEDS):
        write(tmp_path / f"pspump_{rpm}rpm_2026-12-22.wav",
              make(cfg, rpm, tones=shaft(165 / TRUE_DIA)(rpm), seed=20 + k))
    wavs = sorted(str(p) for p in tmp_path.glob("*.wav"))
    assert cal.main([*wavs, "--config", str(config_mod.EXAMPLE)]) == 0
    assert "| ps_pump | 135 |" in (tmp_path / "calibration_report.md").read_text()
