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

  const harmonicLabel = (base, h) => (h === 1 ? base : `${base} ×${h} (harmonic)`);
  const fmtG = (v) => String(+v.toPrecision(6));   // Python's {:g}

  function line(component, kind, label, hz, band, approx = false, placeholder = false, harmonic = 1) {
    return {
      component, kind, label, harmonic, hz,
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
    const perRev = eng.cylinders / ((eng.strokes || 4) / 2.0);
    for (const h of FIRING_HARMONICS)
      lines.push(line("engine", "firing", harmonicLabel(`firing (${fmtG(perRev)} per rev)`, h), fire * h, none, false, false, h));

    const fc = crankHz(rpm);
    for (const h of SHAFT_HARMONICS)
      lines.push(line(driverName, "shaft", harmonicLabel("shaft speed", h), fc * h, none, false, false, h));

    const belt = cfg.belt;
    const fb = beltPassHz(rpm, dCrank, belt.length_mm);
    const beltPh = drvPh || !!belt.placeholder;
    for (const h of BELT_HARMONICS)
      lines.push(line("belt", "belt_pass", harmonicLabel("belt pass", h), fb * h, none, false, beltPh, h));

    for (const name of names) {
      const p = pulleys[name];
      let fr, band, ph;
      if (name === driverName) {
        fr = fc; band = none; ph = false;
      } else {
        fr = pulleyHz(rpm, dCrank, p.dia_mm);
        band = slip;
        ph = drvPh || !!p.placeholder;
        for (const h of SHAFT_HARMONICS)
          lines.push(line(name, "shaft", harmonicLabel("shaft speed", h), fr * h, slip, false, ph, h));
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
            lines.push(line(name, key, harmonicLabel(`${bname} ${key}`, h), defs[key] * h, band, approx, ph, h));
          }
        }
      }
    }
    return lines;
  }

  // Port of config.resolve in belt_acoustics/config.py: validate a raw vehicle config and
  // fill in bearing geometry from the catalog. Throws Error with a readable message.
  function resolve(raw, catalog) {
    const cfg = JSON.parse(JSON.stringify(raw || {}));
    for (const key of ["engine", "belt", "pulleys"]) {
      if (!(key in cfg) || cfg[key] == null) throw new Error(`config is missing '${key}'`);
    }
    if (!cfg.engine.cylinders) throw new Error("engine.cylinders is required");
    if (!cfg.belt.length_mm) throw new Error("belt.length_mm is required");
    const drivers = Object.keys(cfg.pulleys).filter((n) => cfg.pulleys[n].driver);
    if (drivers.length !== 1) throw new Error(`exactly one pulley needs driver: true (found ${drivers.length})`);
    const setdefault = (o, k, v) => { if (!(k in o)) o[k] = v; };

    for (const [name, p] of Object.entries(cfg.pulleys)) {
      if (!p.dia_mm || p.dia_mm <= 0) throw new Error(`pulleys.${name}.dia_mm must be a positive number`);
      const resolved = [];
      for (const b0 of p.bearings || []) {
        const b = Object.assign({}, b0);
        if (b.designation != null) {
          const des = String(b.designation);
          b.designation = des;
          if (!(des in catalog)) throw new Error(`pulleys.${name}: bearing '${des}' is not in the bearing catalog`);
          const cat = catalog[des];
          for (const k of ["n", "ball_dia_mm", "contact_deg"]) setdefault(b, k, cat[k] === undefined ? null : cat[k]);
          setdefault(b, "pitch_dia_mm", cat.pitch_dia_mm || (cat.bore_mm + cat.od_mm) / 2.0);
          setdefault(b, "verified", !!cat.verified);
          setdefault(b, "source", cat.source || "");
        } else {
          setdefault(b, "verified", false);
        }
        setdefault(b, "contact_deg", 0.0);
        if (b.contact_deg == null) b.contact_deg = 0.0;
        resolved.push(b);
      }
      p.bearings = resolved;
    }
    setdefault(cfg, "slip_band_pct", [-3.0, 0.0]);
    setdefault(cfg, "analysis", {});
    const a = cfg.analysis;
    setdefault(a, "envelope_band_hz", [2000, 8000]);
    setdefault(a, "match_tolerance_pct", 2.0);
    setdefault(a, "squeal_min_hz", 1000);
    setdefault(a, "rpm_search_pct", 20);
    return cfg;
  }

  const api = { harmonicLabel, crankHz, pulleyHz, beltPassHz, firingHz, bearingDefects, bearingDefectsApprox, predict, resolve };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BeltPhysics = api;
})(typeof self !== "undefined" ? self : this);
