# recordings/

WAV files here are **gitignored**: they stay on your machine. Back them up somewhere private.

Naming: `<component>_<rpm>rpm_<YYYY-MM-DD>.wav`, e.g. `pspump_1500rpm_2026-12-07.wav`.
The component should match a pulley key in your config (`ps_pump`, `alternator`, …);
underscores and hyphens are ignored when matching, so `pspump` works.

Keep a baseline set (each component at idle, ~1500 and ~2500 RPM) so later recordings
can be compared with `--compare`.
