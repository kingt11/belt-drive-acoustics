# recordings/

WAV files here are **gitignored**: they stay on your machine. Back them up somewhere private.

Naming: `<component>_<rpm>rpm_<YYYY-MM-DD>.wav`, e.g. `pspump_1500rpm_2026-12-07.wav`.
The component should match a pulley key in your config (`ps_pump`, `alternator`, …);
underscores and hyphens are ignored when matching, so `pspump` works.

Cold vs warm: add `-cold` or `-warm` after the component, e.g. `pspump-cold_1500rpm_2026-12-22.wav`.

Reference spot: record `reference_<rpm>rpm_<date>.wav` (a bracket or head bolt with no rotating
part nearby) first and last in each session, at each RPM. Every clip from the same day,
cold/warm tag and RPM is compared with it, which separates sounds local to a part from
engine-wide ones. A second take of the same name gets `_take2` at the end.

Analyze a whole session at once to get `session_report.md`:
`python -m belt_acoustics.analyze recordings/*_2026-12-22.wav`

Keep a baseline set (each component at idle, ~1500 and ~2500 RPM) so later recordings
can be compared with `--compare`.
