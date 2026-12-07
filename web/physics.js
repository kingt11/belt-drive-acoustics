// Port of belt_acoustics/physics.py. Keep the two in step:
// tests/test_parity.mjs checks this file against tests/golden.json (made by physics.py).
(function (root) {
  "use strict";

  const SHAFT_HARMONICS = [1, 2, 3];
  const DEFECT_HARMONICS = [1, 2];
  const BELT_HARMONICS = [1, 2, 3];
  const FIRING_HARMONICS = [1, 2, 3, 4];
  const APPROX_BPFO = 0.4;
  const APPROX_BPFI = 0.6;

  const crankHz = (rpm) => rpm / 60.0;
  const pulleyHz = (rpm, dCrank, dPulley) => crankHz(rpm) * dCrank / dPulley;
  const beltPassHz = (rpm, dCrank, beltLen) => (Math.PI * dCrank * crankHz(rpm)) / beltLen;
  const firingHz = (rpm, cylinders, strokes = 4) => crankHz(rpm) * cylinders / (strokes / 2.0);

  function bearingDefects(fr, n, d, D, contactDeg = 0.0) {
    const r = (d / D) * Math.cos(contactDeg * Math.PI / 180.0);
    return {
      BPFO: (n / 2.0) * fr * (1.0 - r),
      BPFI: (n / 2.0) * fr * (1.0 + r),
      BSF: (D / (2.0 * d)) * fr * (1.0 - r * r),
      FTF: (fr / 2.0) * (1.0 - r),
    };
  }

  function bearingDefectsApprox(fr, n) {
    return { BPFO: APPROX_BPFO * n * fr, BPFI: APPROX_BPFI * n * fr };
  }

  function line(component, kind, label, hz, band, approx = false, placeholder = false) {
    return {
      component, kind, label, hz,
      lo: hz * (1.0 + band[0] / 100.0),
      hi: hz * (1.0 + band[1] / 100.0),
      approx: !!approx,
      placeholder: !!placeholder,
    };
  }

  function predict(cfg, rpm) {
    const lines = [];
    const pulleys = cfg.pulleys;
    const names = Object.keys(pulleys);
    const driverName = names.find((n) => pulleys[n].driver);
    const drv = pulleys[driverName];
    const dCrank = drv.dia_mm;
    const drvPh = !!drv.placeholder;
    const slip = cfg.slip_band_pct || [-3.0, 0.0];
    const none = [0.0, 0.0];

    const eng = cfg.engine;
    const fire = firingHz(rpm, eng.cylinders, eng.strokes || 4);
    for (const h of FIRING_HARMONICS) lines.push(line("engine", "firing", `firing ${h}x`, fire * h, none));

    const fc = crankHz(rpm);
    for (const h of SHAFT_HARMONICS) lines.push(line(driverName, "shaft", `${h}x shaft`, fc * h, none));

    const belt = cfg.belt;
    const fb = beltPassHz(rpm, dCrank, belt.length_mm);
    const beltPh = drvPh || !!belt.placeholder;
    for (const h of BELT_HARMONICS) lines.push(line("belt", "belt_pass", `belt pass ${h}x`, fb * h, none, false, beltPh));

    for (const name of names) {
      const p = pulleys[name];
      let fr, band, ph;
      if (name === driverName) {
        fr = fc; band = none; ph = false;
      } else {
        fr = pulleyHz(rpm, dCrank, p.dia_mm);
        band = slip;
        ph = drvPh || !!p.placeholder;
        for (const h of SHAFT_HARMONICS) lines.push(line(name, "shaft", `${h}x shaft`, fr * h, slip, false, ph));
      }
      for (const b of p.bearings || []) {
        const bname = b.name || "bearing";
        const n = b.n;
        if (!n) continue;
        let defs, approx;
        if (b.ball_dia_mm && b.pitch_dia_mm) {
          defs = bearingDefects(fr, n, b.ball_dia_mm, b.pitch_dia_mm, b.contact_deg || 0.0);
          approx = !b.verified;
        } else {
          defs = bearingDefectsApprox(fr, n);
          approx = true;
        }
        for (const key of Object.keys(defs)) {
          const harmonics = ["BPFO", "BPFI", "BSF"].includes(key) ? DEFECT_HARMONICS : [1];
          for (const h of harmonics) {
            const lab = `${bname} ${key}` + (h > 1 ? ` ${h}x` : "");
            lines.push(line(name, key, lab, defs[key] * h, band, approx, ph));
          }
        }
      }
    }
    return lines;
  }

  const api = { crankHz, pulleyHz, beltPassHz, firingHz, bearingDefects, bearingDefectsApprox, predict };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BeltPhysics = api;
})(typeof self !== "undefined" ? self : this);
