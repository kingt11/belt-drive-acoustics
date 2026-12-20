// "How these are calculated" (worked examples from the current profile and RPM) and the
// "Where to probe" guide (generic diagram + per-part instructions).
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const App = window.BeltApp, P = window.BeltPhysics;
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const f2 = (v) => v.toFixed(2);

  // ---------------------------------------------------------------- explainer
  function renderHow() {
    const cfg = App.getConfig();
    if (!cfg) return;
    const rpm = App.getRpm();
    const names = Object.keys(cfg.pulleys);
    const drvName = names.find((n) => cfg.pulleys[n].driver);
    const dC = cfg.pulleys[drvName].dia_mm;
    const fc = P.crankHz(rpm);
    const cyl = cfg.engine.cylinders, strokes = cfg.engine.strokes || 4;
    const perRev = cyl / (strokes / 2);
    const fire = P.firingHz(rpm, cyl, strokes);
    const slip = cfg.slip_band_pct || [-3, 0];
    const pulleyRows = names.filter((n) => n !== drvName).map((n) => {
      const d = cfg.pulleys[n].dia_mm;
      return `<li><b>${esc(n)}</b>: ${f2(fc)} × ${dC} ÷ ${d} = <b>${f2(P.pulleyHz(rpm, dC, d))} Hz</b>
        (${(P.pulleyHz(rpm, dC, d) * 60).toFixed(0)} RPM)${cfg.pulleys[n].placeholder ? " *" : ""}</li>`;
    }).join("");
    const belt = cfg.belt.length_mm, v = Math.PI * dC * fc;
    // one bearing worked example, if any
    let bearing = "";
    for (const n of names) {
      const b = (cfg.pulleys[n].bearings || []).find((x) => x.n && x.ball_dia_mm && x.pitch_dia_mm);
      if (!b) continue;
      const fr = n === drvName ? fc : P.pulleyHz(rpm, dC, cfg.pulleys[n].dia_mm);
      const r = b.ball_dia_mm / b.pitch_dia_mm;
      const d = P.bearingDefects(fr, b.n, b.ball_dia_mm, b.pitch_dia_mm, b.contact_deg || 0);
      bearing = `<p>Example, the <b>${esc(n)}</b> ${esc(b.designation || "")} bearing: ${b.n} balls, ball Ø ${b.ball_dia_mm} mm,
        pitch Ø ${(+b.pitch_dia_mm).toFixed(1)} mm, so d/D = ${r.toFixed(3)}; shaft ${f2(fr)} Hz →
        BPFO ${f2(d.BPFO)}, BPFI ${f2(d.BPFI)}, BSF ${f2(d.BSF)}, FTF ${f2(d.FTF)} Hz.</p>`;
      break;
    }
    $("howBody").innerHTML = `
      <p>Everything follows from engine speed and your measurements (here: <b>${esc(cfg.label || "profile")}</b> at <b>${rpm} RPM</b>).</p>
      <p><b>1. Crank.</b> <code>RPM ÷ 60</code>: ${rpm} ÷ 60 = <b>${f2(fc)} Hz</b> (turns per second).</p>
      <p><b>2. Each pulley.</b> <code>crank Hz × crank Ø ÷ pulley Ø</code>. A smaller pulley spins faster.</p>
      <ul>${pulleyRows}</ul>
      <p>The belt slips a little, so real speeds run up to ${Math.abs(slip[0])} % lower. That's why the table shows a <b>band</b>.</p>
      <p><b>3. Engine firing.</b> A ${strokes}-stroke engine fires each cylinder once every ${strokes / 2} turn${strokes / 2 > 1 ? "s" : ""},
        so ${cyl} cylinders fire <b>${+perRev.toFixed(3)} times per turn</b>: ${f2(fc)} × ${+perRev.toFixed(3)} = <b>${f2(fire)} Hz</b>.
        The ×2, ×3, ×4 lines are <b>harmonics</b> (multiples) of that one frequency, not cylinder numbers. They're listed
        because a phone mic loses the low fundamental but hears the multiples. The tool uses them to measure your real RPM.</p>
      <p><b>4. Belt pass.</b> How often one spot on the belt comes round: <code>π × crank Ø × crank Hz ÷ belt length</code>
        = π × ${dC} × ${f2(fc)} ÷ ${belt} = <b>${f2(v / belt)} Hz</b>. A cracked rib ticks at this rate.</p>
      <p><b>5. Bearing fault tones.</b> From the shaft speed and the bearing's ball count (n), ball Ø (d) and pitch Ø (D):</p>
      <ul>
        <li><b>BPFO</b> outer-race flaw: <code>n/2 × shaft × (1 − d/D)</code></li>
        <li><b>BPFI</b> inner-race flaw: <code>n/2 × shaft × (1 + d/D)</code></li>
        <li><b>BSF</b> ball flaw: <code>D/(2d) × shaft × (1 − (d/D)²)</code></li>
        <li><b>FTF</b> cage: <code>shaft/2 × (1 − d/D)</code></li>
      </ul>
      ${bearing}
      <p>With only a ball count, a rule of thumb is used (BPFO ≈ 0.4 × n × shaft, BPFI ≈ 0.6 × n × shaft) and the line is marked <b>~</b>.</p>
      <p><b>6. Shaft harmonics.</b> Every pulley also gets ×2 and ×3 of its shaft speed: strong ×1 suggests imbalance, strong ×2/×3 misalignment or looseness.</p>
      <p><b>Flags:</b> <b>*</b> depends on a value marked "not measured"; <b>~</b> approximate bearing geometry.</p>`;
  }

  // ------------------------------------------------------------- probe guide
  // Generic schematic (front view), used when the profile has no layout. Positions are illustrative only.
  const PARTS = [
    { key: "fan", x: 180, y: 118, r: 74, fan: true },
    { key: "water_pump", label: "Water pump", x: 180, y: 118, r: 34, match: /water|wp|coolant/ },
    { key: "crank", label: "Crank", x: 180, y: 240, r: 42, match: /crank/, driver: true },
    { key: "alternator", label: "Alternator", x: 58, y: 168, r: 22, match: /alt/ },
    { key: "ps_pump", label: "Power steering", x: 304, y: 104, r: 30, match: /ps|steer/ },
    { key: "idler", label: "Idler", x: 92, y: 66, r: 16, match: /idler/ },
    { key: "tensioner", label: "Tensioner", x: 286, y: 210, r: 16, match: /tension/ },
  ];
  const DOTS = [
    { n: 1, part: "alternator", x: 34, y: 150, title: "Alternator",
      text: "<b>Front bearing:</b> the front housing right behind the pulley, on a mounting ear or the head of a through-bolt close to the shaft. <b>Rear bearing:</b> the centre of the rear housing (back of the alternator). Record both if you can; compare front vs rear." },
    { n: 2, part: "ps_pump", x: 340, y: 78, title: "Power steering pump",
      text: "The pump <b>body just behind the pulley</b> (where the shaft bearing is), or a mounting bolt head that threads into the pump. <b>Not the reservoir</b>: it carries fluid noise. A whine that rises when you turn the wheel is the pump or fluid, not a pulley bearing." },
    { n: 3, part: "water_pump", x: 224, y: 160, title: "Water pump",
      text: "A <b>pump-housing bolt head</b> next to the shaft, reached from the side and low, <b>below the fan</b>. The fan shares the water-pump shaft. Engine off while you place the probe, then restart." },
    { n: 4, part: "idler", x: 92, y: 66, title: "Idler pulley",
      text: "The <b>centre bolt head</b>. It doesn't turn, and it sits directly on the bearing's inner race, the best spot of all. Never touch the spinning pulley face." },
    { n: 5, part: "tensioner", x: 286, y: 210, title: "Tensioner",
      text: "The <b>pulley's centre bolt</b> (bearing) and, separately, the <b>arm's pivot bolt</b> (a worn pivot clunks or chatters). Some engines have no automatic tensioner; skip if yours doesn't." },
    { n: 6, part: "crank", x: 180, y: 190, title: "Crank (front seal area)",
      text: "The <b>timing cover next to the crank seal</b>, just above the damper. <b>Never the damper or its bolt</b>: they spin. Mostly useful as a comparison; crank-area noises are usually internal, not accessory." },
    { n: 7, part: null, x: 334, y: 268, title: "Reference spot",
      text: "A bracket or head bolt with <b>no rotating part close by</b>. Listen here first: that's this engine's normal background. Anything you only hear at one part is the interesting bit." },
  ];

  let currentDots = DOTS;

  function profileHas(part) {
    const cfg = App.getConfig();
    if (!cfg || !part) return true;
    const p = PARTS.find((x) => x.key === part);
    return Object.entries(cfg.pulleys).some(([n, q]) => p.match.test(n) || (p.driver && q.driver));
  }

  // A profile may carry its own front-view layout (pulley positions, belt order, probe
  // spots); otherwise the generic schematic above is used.
  function layoutOf(cfg) {
    const L = cfg && cfg.layout;
    if (!L || !L.parts || !Array.isArray(L.belt)) return null;
    const parts = L.belt.map((k) => L.parts[k] && Object.assign({ key: k }, L.parts[k])).filter(Boolean);
    return parts.length >= 2 ? { L, parts } : null;
  }

  // Common tangent from circle a to circle b for a belt leaving a and arriving at b, where each
  // pulley's wrap ("cw"/"ccw", front view, SVG y-down) says which side of the belt it sits on.
  function tangent(a, b) {
    const side = (p) => (p.wrap === "ccw" ? -1 : 1);
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy), phi = Math.atan2(dy, dx);
    for (const ea of [1, -1]) for (const eb of [1, -1]) for (const pm of [1, -1]) {
      const c = (eb * b.r - ea * a.r) / L;
      if (Math.abs(c) > 1) continue;
      const th = phi + pm * Math.acos(c), nx = Math.cos(th), ny = Math.sin(th);
      const ta = { x: a.x - ea * a.r * nx, y: a.y - ea * a.r * ny };
      const tb = { x: b.x - eb * b.r * nx, y: b.y - eb * b.r * ny };
      const ux = tb.x - ta.x, uy = tb.y - ta.y;
      const cross = (p, t) => Math.sign(ux * (p.y - t.y) - uy * (p.x - t.x));
      if (cross(a, ta) === side(a) && cross(b, tb) === side(b)) return [ta, tb];
    }
    return [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
  }

  function beltPath(parts) {
    const n = parts.length, segs = parts.map((p, i) => tangent(p, parts[(i + 1) % n]));
    let d = `M${segs[0][0].x.toFixed(1)},${segs[0][0].y.toFixed(1)}`;
    for (let i = 0; i < n; i++) {
      const [, arrive] = segs[i], [leave] = segs[(i + 1) % n], p = parts[(i + 1) % n];
      d += ` L${arrive.x.toFixed(1)},${arrive.y.toFixed(1)}`;
      const a0 = Math.atan2(arrive.y - p.y, arrive.x - p.x), a1 = Math.atan2(leave.y - p.y, leave.x - p.x);
      const cw = p.wrap !== "ccw", tau = 2 * Math.PI;
      const sweep = (((cw ? a1 - a0 : a0 - a1) % tau) + tau) % tau;
      d += ` A${p.r},${p.r} 0 ${sweep > Math.PI ? 1 : 0} ${cw ? 1 : 0} ${leave.x.toFixed(1)},${leave.y.toFixed(1)}`;
    }
    return { d: d + " Z", segs };
  }

  function renderProbe() {
    const g = $("probeParts"), d = $("probeDots");
    const ns = "http://www.w3.org/2000/svg";
    const el = (tag, attrs, parent) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.appendChild(e); return e; };
    g.innerHTML = ""; d.innerHTML = "";
    const lay = layoutOf(App.getConfig());
    $("probeNote").innerHTML = lay
      ? "This profile's own layout, traced from its belt-routing diagram (positions not to scale). Arrows show belt travel; grey pulleys run on the belt's smooth back side. Tap a red dot for that spot."
      : "Generic layout: real engines differ, so match by <b>part</b>, not by position. Tap a red dot for that spot. Faded parts aren't in the current profile.";
    const dots = lay ? (lay.L.probe || []) : DOTS;
    if (lay) {
      const fan = lay.L.fan && lay.L.parts[lay.L.fan.part];
      if (fan) {
        el("circle", { cx: fan.x, cy: fan.y, r: lay.L.fan.r, fill: "url(#hatch)", stroke: "#d62728", "stroke-dasharray": "4 3", "stroke-width": 1 }, g);
      }
      const belt = beltPath(lay.parts);
      el("path", { d: belt.d, fill: "none", stroke: "#333", "stroke-width": 5, "stroke-linejoin": "round", opacity: 0.35 }, g);
      for (const [a, b] of belt.segs) {               // direction arrows mid-span
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 30) continue;
        const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const pts = [[mx + ux * 6, my + uy * 6], [mx - ux * 4 - uy * 5, my - uy * 4 + ux * 5], [mx - ux * 4 + uy * 5, my - uy * 4 - ux * 5]];
        el("polygon", { points: pts.map((q) => q.join(",")).join(" "), fill: "#333", opacity: 0.6 }, g);
      }
      for (const p of lay.parts) {
        const back = p.wrap === "ccw";
        el("circle", { cx: p.x, cy: p.y, r: p.r, fill: back ? "#e9e9ec" : "#fff", stroke: "#1d1d1f", "stroke-width": 2 }, g);
        el("circle", { cx: p.x, cy: p.y, r: Math.max(3, p.r * 0.15), fill: "#1d1d1f" }, g);
        const t = el("text", { x: p.lx ?? p.x, y: p.ly ?? p.y + p.r + 12, "text-anchor": "middle", "font-size": 10.5, fill: "#1d1d1f" }, g);
        t.textContent = p.label || p.key;
      }
      if (fan) {
        el("text", { x: fan.x, y: fan.y + lay.L.fan.r + 12, "text-anchor": "middle", "font-size": 10, fill: "#b42318" }, g).textContent = "FAN: danger zone";
      }
    } else {
      // belt: a simple loop through the pulleys (schematic, not real routing)
      const order = ["crank", "alternator", "idler", "water_pump", "ps_pump", "tensioner"].map((k) => PARTS.find((p) => p.key === k));
      el("polygon", { points: order.map((p) => `${p.x},${p.y}`).join(" "), fill: "none", stroke: "#333", "stroke-width": 7, "stroke-linejoin": "round", opacity: 0.18 }, g);
      for (const p of PARTS) {
        if (p.fan) {
          el("circle", { cx: p.x, cy: p.y, r: p.r, fill: "url(#hatch)", stroke: "#d62728", "stroke-dasharray": "4 3", "stroke-width": 1 }, g);
          el("text", { x: p.x, y: p.y - p.r - 4, "text-anchor": "middle", "font-size": 10, fill: "#b42318" }, g).textContent = "FAN: danger zone";
          continue;
        }
        const has = profileHas(p.key);
        const grp = el("g", { class: has ? "" : "faded" }, g);
        el("circle", { cx: p.x, cy: p.y, r: p.r, fill: "#fff", stroke: "#1d1d1f", "stroke-width": 2 }, grp);
        el("circle", { cx: p.x, cy: p.y, r: Math.max(3, p.r * 0.18), fill: "#1d1d1f" }, grp);
        const ty = p.key === "crank" ? p.y + p.r + 13 : p.y + p.r + 12;
        el("text", { x: p.x, y: ty, "text-anchor": "middle", "font-size": 11, fill: "#1d1d1f" }, grp).textContent = p.label;
      }
      el("line", { x1: 286, y1: 210, x2: 262, y2: 236, stroke: "#1d1d1f", "stroke-width": 4, "stroke-linecap": "round" }, g);
    }
    for (const dot of dots) {
      const has = lay ? true : profileHas(dot.part);
      const grp = el("g", { class: "dot" + (has ? "" : " faded"), tabindex: 0, role: "button", "aria-label": dot.title }, d);
      el("circle", { cx: dot.x, cy: dot.y, r: 10, fill: "#d62728", stroke: "#fff", "stroke-width": 2 }, grp);
      el("text", { x: dot.x, y: dot.y + 4, "text-anchor": "middle", "font-size": 11, "font-weight": 700, fill: "#fff" }, grp).textContent = dot.n;
      const show = () => showDot(dot, has);
      if (!dot.part) el("text", { x: dot.x, y: dot.y + 22, "text-anchor": "middle", "font-size": 10, fill: "#666" }, grp).textContent = "reference";
      grp.addEventListener("click", show);
      grp.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") show(); });
    }
    const ref = dots.find((x) => !x.part);
    if (!$("probeInfo").dataset.shown || $("probeInfo").dataset.mode !== (lay ? "layout" : "generic")) {
      delete $("probeInfo").dataset.shown;
      $("probeInfo").dataset.mode = lay ? "layout" : "generic";
      $("probeInfo").innerHTML = "<b>Tap a numbered dot.</b> Rule of thumb: probe the <b>stationary</b> metal closest to each bearing (a housing or a bolt that threads into it)" +
        (ref ? `, and start at spot ${ref.n} to learn the engine's normal sound.` : ".");
    }
    currentDots = dots;
  }

  function showDot(dot, has) {
    $("probeInfo").dataset.shown = "1";
    $("probeInfo").innerHTML = `<b>${dot.n}. ${esc(dot.title)}</b>${has ? "" : " <span class='muted'>(not in the current profile)</span>"}<br>${dot.text}`;
  }

  App.onConfigChange.push(() => { renderHow(); renderProbe(); });
  for (const id of ["rpm", "rpmSlider"]) $(id).addEventListener("input", renderHow);
  window.BeltGuide = { showDot: (n) => { const d = currentDots.find((x) => x.n === n); if (d) showDot(d, profileHas(d.part)); } };
  if (App.getConfig()) { renderHow(); renderProbe(); }
})();
