"""Synthetic test recordings with known content.

    python tests/synth.py out_dir      # writes a few demo WAVs for trying the tools
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from belt_acoustics.physics import firing_hz  # noqa: E402

FS = 48000


def make(cfg, rpm_true, dur=12.0, fs=FS, defect_hz=None, squeal_hz=None,
         resonance_hz=4000.0, noise=0.05, seed=0, squeal_amp=0.3, defect_amp=0.6, tones=()):
    rng = np.random.default_rng(seed)
    n = int(dur * fs)
    t = np.arange(n) / fs
    x = noise * rng.standard_normal(n)

    eng = cfg["engine"]
    f1 = firing_hz(rpm_true, eng["cylinders"], eng.get("strokes", 4))
    for h, a in ((1, 0.08), (2, 0.15), (3, 0.08), (4, 0.04)):
        x += a * np.sin(2 * np.pi * f1 * h * t + h)

    if defect_hz:
        # Bearing defect: impulses at defect_hz ringing a structural resonance.
        period = fs / defect_hz
        k = np.arange(0, n, period).astype(int)
        imp = np.zeros(n)
        imp[k] = 1.0
        tau = np.arange(int(0.004 * fs)) / fs
        ring = np.exp(-tau / 0.0006) * np.sin(2 * np.pi * resonance_hz * tau)
        x += defect_amp * np.convolve(imp, ring)[:n]

    for hz, amp in tones:        # extra steady tones, e.g. a pulley's shaft harmonics
        x += amp * np.sin(2 * np.pi * hz * t + hz)

    if squeal_hz:
        x += squeal_amp * np.sin(2 * np.pi * squeal_hz * t) * (1 + 0.2 * np.sin(2 * np.pi * 3 * t))

    return x / np.max(np.abs(x))


def write(path, x, fs=FS):
    wavfile.write(str(path), fs, (x * 32000).astype(np.int16))


if __name__ == "__main__":
    from belt_acoustics import config as config_mod
    from belt_acoustics.physics import predict

    out = Path(sys.argv[1] if len(sys.argv) > 1 else "recordings")
    out.mkdir(parents=True, exist_ok=True)
    cfg = config_mod.load(config_mod.EXAMPLE)
    rpm = 1500
    bpfo = next(ln for ln in predict(cfg, rpm) if ln["component"] == "alternator"
                and ln["kind"] == "BPFO" and ln["label"].endswith("BPFO"))
    write(out / "alternator_1500rpm_demo-healthy.wav", make(cfg, rpm * 1.03, seed=1))
    write(out / "alternator_1500rpm_demo-bearing.wav",
          make(cfg, rpm * 1.03, defect_hz=bpfo["hz"] * 1.03 * 0.99, seed=2))
    write(out / "pspump_1500rpm_demo-squeal.wav", make(cfg, rpm, squeal_hz=2700, seed=3))
    print(f"wrote demo WAVs to {out}/")
