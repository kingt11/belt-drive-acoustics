"""Write the demo clips used by tests/browser/advanced_check.cjs.

    python tests/browser/make_clips.py OUT_DIR

  alternator_1500rpm_2026-11-01.wav   healthy baseline
  alternator_1550rpm_2026-12-07.wav   outer-race defect appears (same part, a month later)
  alternator_800rpm_2026-12-07.wav    defect, low RPM   } with the 1550 clip: waterfall set
  alternator_2500rpm_2026-12-07.wav   defect, high RPM  }
  session/reference_1550rpm_2026-12-07.wav   reference spot (healthy), added last
"""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE.parent.parent)]

from synth import make, write  # noqa: E402
from belt_acoustics import config as config_mod  # noqa: E402
from belt_acoustics.physics import predict  # noqa: E402


def main(out: Path):
    out.mkdir(parents=True, exist_ok=True)
    cfg = config_mod.load(config_mod.EXAMPLE)

    def bpfo(rpm):
        return next(ln for ln in predict(cfg, rpm)
                    if ln["component"] == "alternator" and ln["label"] == "drive_end BPFO")["hz"]

    write(out / "alternator_1500rpm_2026-11-01.wav", make(cfg, 1500, seed=11))
    for rpm in (800, 1550, 2500):
        write(out / f"alternator_{rpm}rpm_2026-12-07.wav", make(cfg, rpm, defect_hz=bpfo(rpm) * 0.99, seed=rpm))
    (out / "session").mkdir(exist_ok=True)
    write(out / "session" / "reference_1550rpm_2026-12-07.wav", make(cfg, 1550, seed=99))
    print(f"wrote clips to {out}")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
