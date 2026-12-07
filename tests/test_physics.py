import math

import pytest

from belt_acoustics import config as config_mod
from belt_acoustics import physics as ph


def test_basic_rates():
    assert ph.crank_hz(1500) == 25.0
    assert ph.pulley_hz(1500, 165, 62) == pytest.approx(25 * 165 / 62)
    assert ph.firing_hz(1200, 6) == pytest.approx(60.0)       # 6 cyl 4-stroke: rpm/20
    assert ph.firing_hz(1200, 4) == pytest.approx(40.0)
    v = math.pi * 165 * 25.0
    assert ph.belt_pass_hz(1500, 165, 2050) == pytest.approx(v / 2050)


def test_bearing_formulas_6203_worked_example():
    # 6203: n=8, d=6.747 mm, D=(17+40)/2=28.5 mm, shaft 30 Hz.
    # Hand calc: r = d/D = 0.236737
    d = ph.bearing_defects(30.0, 8, 6.747, 28.5, 0.0)
    assert d["BPFO"] == pytest.approx(91.592, abs=0.001)
    assert d["BPFI"] == pytest.approx(148.408, abs=0.001)
    assert d["FTF"] == pytest.approx(11.449, abs=0.001)
    assert d["BSF"] == pytest.approx(59.81, abs=0.01)
    # Identities that must hold for any geometry:
    assert d["BPFO"] + d["BPFI"] == pytest.approx(8 * 30.0)
    assert d["BPFO"] == pytest.approx(8 * d["FTF"])


def test_contact_angle_reduces_ratio():
    a = ph.bearing_defects(30, 8, 6.747, 28.5, 0)
    b = ph.bearing_defects(30, 8, 6.747, 28.5, 15)
    assert b["BPFO"] > a["BPFO"] and b["BPFI"] < a["BPFI"]


def test_fallback_is_flagged_approx():
    cfg = config_mod.load(config_mod.EXAMPLE)
    lines = ph.predict(cfg, 1500)
    wp = [ln for ln in lines if ln["component"] == "water_pump" and ln["kind"] == "BPFO"]
    assert wp and all(ln["approx"] for ln in wp)
    fr = ph.pulley_hz(1500, 165, 150)
    assert wp[0]["hz"] == pytest.approx(0.4 * 8 * fr)


def test_slip_band_and_flags():
    cfg = config_mod.load(config_mod.EXAMPLE)
    lines = ph.predict(cfg, 1000)
    alt = next(ln for ln in lines if ln["component"] == "alternator" and ln["label"] == "shaft speed")
    assert alt["hi"] == pytest.approx(alt["hz"])
    assert alt["lo"] == pytest.approx(alt["hz"] * 0.97)
    assert alt["placeholder"]
    fire = next(ln for ln in lines if ln["kind"] == "firing")
    assert fire["lo"] == fire["hi"] == fire["hz"] and not fire["placeholder"]
    # verified catalog bearing (6203) -> not approx
    bp = next(ln for ln in lines if ln["component"] == "alternator" and ln["kind"] == "BPFO")
    assert not bp["approx"]


def test_config_validation():
    good = {"engine": {"cylinders": 6}, "belt": {"length_mm": 2000},
            "pulleys": {"crank": {"dia_mm": 160, "driver": True}, "alt": {"dia_mm": 60}}}
    config_mod.resolve(good)
    bad = {**good, "pulleys": {"crank": {"dia_mm": 160}, "alt": {"dia_mm": 60}}}
    with pytest.raises(config_mod.ConfigError):
        config_mod.resolve(bad)
    unknown = {**good, "pulleys": {"crank": {"dia_mm": 160, "driver": True},
                                   "alt": {"dia_mm": 60, "bearings": [{"designation": "9999"}]}}}
    with pytest.raises(config_mod.ConfigError):
        config_mod.resolve(unknown)
