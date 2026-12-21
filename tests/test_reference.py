"""Reference-spot comparison and session summary on a synthetic session.

The session: a squeal at 2700 Hz that is strong at the PS pump and only carried weakly to
the idler and the reference spot, plus an alternator bearing defect heard only there.
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from belt_acoustics import analyze as an
from belt_acoustics import config as config_mod
from belt_acoustics.physics import predict

from synth import make, write

DATE = "2026-12-22"
SQUEAL = 2700.0
HERE = Path(__file__).resolve().parent


def alt_bpfo(cfg, rpm):
    return next(ln for ln in predict(cfg, rpm)
                if ln["component"] == "alternator" and ln["label"] == "drive_end BPFO")["hz"]


def write_session(d, cfg):
    """Write the synthetic session into directory d; return the file paths."""
    clips = {
        f"reference-cold_1500rpm_{DATE}.wav": dict(squeal_hz=SQUEAL, squeal_amp=0.02, seed=21),
        f"pspump-cold_1500rpm_{DATE}.wav": dict(squeal_hz=SQUEAL, squeal_amp=0.3, seed=22),
        f"idler-cold_1500rpm_{DATE}.wav": dict(squeal_hz=SQUEAL, squeal_amp=0.02, seed=23),
        f"alternator_1500rpm_{DATE}_cold.wav": dict(squeal_hz=SQUEAL, squeal_amp=0.02,
                                                    defect_hz=alt_bpfo(cfg, 1500), seed=24),
        f"pspump-warm_1500rpm_{DATE}.wav": dict(seed=25),
    }
    paths = []
    for name, kw in clips.items():
        write(d / name, make(cfg, 1500, **kw))
        paths.append(d / name)
    return paths


@pytest.fixture(scope="module")
def cfg():
    return config_mod.load(config_mod.EXAMPLE)


@pytest.fixture(scope="module")
def session(tmp_path_factory, cfg):
    d = tmp_path_factory.mktemp("session")
    paths = write_session(d, cfg)
    results = [an.analyze(p, cfg) for p in paths]
    metas = [an.clip_meta(p) for p in paths]
    pairs = an.pair_references(metas)
    for i, j in pairs.items():
        an.apply_reference(results[i], results[j], cfg)
    by = {p.name.split("_")[0] + ("_cold" if "cold" in p.name else "_warm"): r
          for p, r in zip(paths, results)}
    return {"paths": paths, "results": results, "metas": metas, "pairs": pairs, "by": by}


def test_clip_meta():
    m = an.clip_meta(f"pspump-cold_1500rpm_{DATE}.wav")
    assert m == {"component": "pspump", "rpm": 1500.0, "condition": "cold", "date": DATE,
                 "is_reference": False}
    m = an.clip_meta(f"alternator_900rpm_{DATE}_warm.wav")
    assert (m["component"], m["condition"]) == ("alternator", "warm")
    assert an.clip_meta(f"ref_1500rpm_{DATE}.wav")["is_reference"]
    assert an.clip_meta("random.wav")["condition"] is None


def test_pairing_respects_condition(session):
    names = [p.name for p in session["paths"]]
    paired = {names[i]: names[j] for i, j in session["pairs"].items()}
    ref = f"reference-cold_1500rpm_{DATE}.wav"
    assert paired[f"pspump-cold_1500rpm_{DATE}.wav"] == ref
    assert paired[f"alternator_1500rpm_{DATE}_cold.wav"] == ref
    assert f"pspump-warm_1500rpm_{DATE}.wav" not in paired     # no warm reference


def test_squeal_local_at_pump_shared_at_idler(session):
    pump, idler = session["by"]["pspump-cold_cold"], session["by"]["idler-cold_cold"]
    sq = next(f for f in pump.flags if f["type"] == "squeal")
    assert sq["verdict"] == "local" and sq["delta_db"] >= 15
    assert any(s.startswith("SQUEAL") and "[LOCAL" in s for s in pump.findings)
    sq = next((f for f in idler.flags if f["type"] == "squeal"), None)
    if sq is not None:                         # weak carried tone may or may not be flagged
        assert sq["verdict"] == "shared"


def test_bearing_local(session):
    alt = session["by"]["alternator_cold"]
    b = next(f for f in alt.flags if f["type"] == "bearing" and f["component"] == "alternator")
    assert b["verdict"] == "local"


def test_unpaired_clip_suggests_reference(session):
    warm = session["by"]["pspump-warm_warm"]
    assert warm.reference is None
    assert any(s.startswith("No reference clip paired") for s in warm.findings)


def test_session_summary_ranks_pump_loudest(session, cfg):
    sm = an.session_summary(session["results"], session["metas"], cfg)
    cold = next(g for g in sm["groups"] if g["condition"] == "cold")
    tone = next(t for t in cold["tones"] if abs(t["hz"] - SQUEAL) < 30)
    assert tone["levels"][0]["component"] == "ps_pump"
    assert tone["margin_db"] >= an.LOCAL_DB
    assert "Loudest at ps_pump" in tone["text"]
    warm = next(g for g in sm["groups"] if g["condition"] == "warm")
    assert any("No reference clip" in n for n in warm["notes"])


def test_cli_session(tmp_path, cfg):
    paths = write_session(tmp_path, cfg)
    assert an.main([*map(str, paths), "--config", str(config_mod.EXAMPLE)]) == 0
    md = (tmp_path / "session_report.md").read_text()
    assert "Loudest at ps_pump" in md
    rep = (tmp_path / f"pspump-cold_1500rpm_{DATE}_report.md").read_text()
    assert "Reference clip: reference-cold_1500rpm" in rep and "vs reference" in rep


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_js_session_matches_python(tmp_path, cfg):
    paths = write_session(tmp_path, cfg)
    r = subprocess.run(["node", str(HERE / "session_js_cli.cjs"),
                        str(HERE.parent / "web" / "profiles" / "example.json"), *map(str, paths)],
                       capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stderr
    js = json.loads(r.stdout)

    results = [an.analyze(p, cfg) for p in paths]
    metas = [an.clip_meta(p) for p in paths]
    for i, j in an.pair_references(metas).items():
        an.apply_reference(results[i], results[j], cfg)
    py_sum = an.session_summary(results, metas, cfg)

    def key(flags, comp):
        # squeal and the probed part's own bearing flags; borderline coincidental matches on
        # other parts can differ between the two ports' peak pickers
        return sorted((f["type"], f.get("component") or "", f.get("kind") or "", f["verdict"] or "")
                      for f in flags if f["type"] == "squeal" or f.get("component") == comp)

    for p, res, jc in zip(paths, results, js["clips"]):
        assert jc["name"] == p.name
        assert key(jc["flags"], res.component) == key(res.flags, res.component), p.name
        assert (jc["reference"] or {}).get("name") == (res.reference or {}).get("name"), p.name
    for pg, jg in zip(py_sum["groups"], js["summary"]["groups"]):
        assert (jg["date"], jg["condition"]) == (pg["date"], pg["condition"])
        assert [round(t["hz"]) for t in jg["tones"]] == [round(t["hz"]) for t in pg["tones"]]
        for pt, jt in zip(pg["tones"], jg["tones"]):
            assert [d["clip"] for d in jt["levels"]] == [d["clip"] for d in pt["levels"]]
            assert jt["text"].split(",")[0] == pt["text"].split(",")[0]
