import json

import pytest

from belt_acoustics import config as config_mod
from belt_acoustics import webapi
from belt_acoustics.physics import predict

from synth import make, write


@pytest.fixture(scope="module")
def cfg():
    return config_mod.load(config_mod.EXAMPLE)


def bpfo(cfg, rpm):
    return next(ln for ln in predict(cfg, rpm)
                if ln["component"] == "alternator" and ln["label"] == "drive_end BPFO")["hz"]


def load(tmp_path, cfg, cid, name, x):
    p = tmp_path / name
    write(p, x)
    return webapi.analyze_clip(cid, str(p), json.dumps(cfg), name=name)


def test_analyze_clip_is_json_and_finds_defect(tmp_path, cfg):
    out = load(tmp_path, cfg, "a", "alternator_1500rpm_2026-12-07.wav",
               make(cfg, 1500, defect_hz=bpfo(cfg, 1500) * 0.99, seed=1))
    json.dumps(out)  # must be serializable
    assert out["date"] == "2026-12-07" and out["component"] == "alternator"
    assert any("BEARING SUSPECT" in s for s in out["findings"])
    assert len(out["psd"]["f"]) == len(out["psd"]["db"]) < 8000
    assert out["summary"]["flags"] == ["BEARING SUSPECT (probed component)"]
    assert out["summary"]["defect_env_db"]["alternator: drive_end BPFO"] > 20


def test_compare_flags_growth_and_normalizes_level(tmp_path, cfg):
    load(tmp_path, cfg, "base", "alternator_1500rpm_2026-11-01.wav", make(cfg, 1500, seed=2))
    # current: defect appears, and the whole clip is quieter (different contact pressure)
    x = make(cfg, 1550, defect_hz=bpfo(cfg, 1550), seed=3)
    load(tmp_path, cfg, "cur", "alternator_1550rpm_2026-12-07.wav", x)
    out = webapi.compare("cur", "base")
    json.dumps(out)
    assert out["caveats"] and "not a measurement standard" in out["caveats"][0]
    env = out["views"]["env"]
    assert env["grew"], out["headline"]
    top = max(env["grew"], key=lambda g: g["delta_db"])
    assert abs(top["hz_now"] - bpfo(cfg, 1550)) / bpfo(cfg, 1550) < 0.03
    assert any("drive_end BPFO" in m for m in top["matches"])


def test_compare_same_setup_reports_nothing(tmp_path, cfg):
    load(tmp_path, cfg, "b1", "alternator_1500rpm_2026-11-01.wav", make(cfg, 1500, seed=4))
    load(tmp_path, cfg, "b2", "alternator_1500rpm_2026-12-07.wav", make(cfg, 1500, seed=5))
    out = webapi.compare("b2", "b1")
    assert "Nothing grew" in out["headline"]


def test_waterfall_separates_moving_and_fixed_lines(tmp_path, cfg):
    import numpy as np

    ids = []
    for rpm in (800, 1500, 2500):
        x = make(cfg, rpm, defect_hz=bpfo(cfg, rpm), seed=rpm)
        t = np.arange(len(x)) / 48000
        x = x + 0.2 * np.sin(2 * np.pi * 480.0 * t)   # fixed-frequency tone (e.g. electrical)
        out = load(tmp_path, cfg, f"w{rpm}", f"alternator_{rpm}rpm_2026-12-07.wav", x / np.abs(x).max())
        ids.append(out["clip_id"])
    wf = webapi.waterfall(ids, "alternator")
    json.dumps(wf)
    assert [round(t["rpm"]) for t in wf["traces"]] == sorted(round(t["rpm"]) for t in wf["traces"])
    moving = [t for t in wf["tracks"] if t["verdict"].startswith("moves")]
    fixed = [t for t in wf["tracks"] if t["verdict"].startswith("fixed")]
    assert any(any("drive_end BPFO" in m for m in t["matches"]) for t in moving), wf["tracks"]
    assert any(abs(t["hz_ref"] - 480) < 3 for t in fixed), wf["tracks"]


def test_waterfall_needs_distinct_rpms(tmp_path, cfg):
    load(tmp_path, cfg, "s1", "alternator_1500rpm_x.wav", make(cfg, 1500, seed=6))
    wf = webapi.waterfall(["s1"])
    assert wf["notes"] and not wf["tracks"]
