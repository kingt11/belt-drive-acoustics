// UI glue for index.html: config handling, prediction table, WAV analysis plots, live mic.
(function () {
  "use strict";
  const P = window.BeltPhysics, A = window.BeltAnalyze;
  const $ = (id) => document.getElementById(id);
  const KEY_PROFILE = "beltAcoustics.profile";   // "site" | "example" | "custom"
  const KEY_CUSTOM = "beltAcoustics.custom";     // raw config the user entered
  const KEY_OLD = "beltAcoustics.config";        // pre-profile versions: migrate to custom
  const PALETTE = ["#1f77b4", "#d62728", "#2ca02c", "#9467bd", "#ff7f0e", "#8c564b", "#e377c2", "#17becf", "#7f7f7f", "#bcbd22"];
  const MM_PER_IN = 25.4;

  let cfg = null, lastAudio = null, colors = {}, catalog = {}, profiles = {};

  // ------------------------------------------------------------------ config
  const getJSON = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(url + ": " + r.status); return r.json(); };

  async function init() {
    [catalog, profiles.site, profiles.example] = await Promise.all(
      [getJSON("bearings.json"), getJSON("profiles/site.json"), getJSON("profiles/example.json")]);
    const old = localStorage.getItem(KEY_OLD);
    if (old && !localStorage.getItem(KEY_CUSTOM)) {
      localStorage.setItem(KEY_CUSTOM, old);
      localStorage.setItem(KEY_PROFILE, "custom");
    }
    localStorage.removeItem(KEY_OLD);
    refreshCustomOption();
    let which = localStorage.getItem(KEY_PROFILE) || "site";
    if (which === "custom" && !customConfig()) which = "site";
    useProfile(which);
  }

  function customConfig() {
    const raw = localStorage.getItem(KEY_CUSTOM);
    if (!raw) return null;
    try { const r = JSON.parse(raw); return Object.assign(P.resolve(r, catalog), { label: r.label || "My vehicle" }); }
    catch (e) { return null; }
  }

  function refreshCustomOption() {
    const opt = $("profileSel").querySelector('option[value="custom"]');
    const c = customConfig();
    opt.disabled = !c;
    opt.textContent = c ? `My vehicle: ${c.label}` : "My vehicle (not set up yet)";
    $("editBtn").textContent = c ? "Edit my vehicle" : "Enter my vehicle";
  }

  function useProfile(which) {
    const c = which === "custom" ? customConfig() : profiles[which];
    if (!c) return;
    localStorage.setItem(KEY_PROFILE, which);
    $("profileSel").value = which;
    $("profileNote").textContent = {
      site: "The site's default sample vehicle. Use “Enter my vehicle” for your own numbers.",
      example: "Generic made-up numbers, for trying the tool.",
      custom: "Your numbers, stored only in this browser.",
    }[which];
    setConfig(c);
  }

  function setConfig(c) {
    cfg = c;
    const comps = ["engine", "belt", ...Object.keys(c.pulleys)];
    colors = {};
    comps.forEach((k, i) => { colors[k] = PALETTE[i % PALETTE.length]; });
    $("cfgLabel").textContent = `Vehicle: ${c.label || "unnamed"}`;
    const sel = $("comp"), cur = sel.value;
    sel.innerHTML = `<option value="">All components</option>` +
      Object.keys(c.pulleys).map((k) => `<option value="${k}">${k}</option>`).join("") +
      `<option value="reference">reference spot</option>`;
    if (cur && (c.pulleys[cur] || cur === "reference")) sel.value = cur;
    anaCache.clear();
    renderTable();
    if (lastAudio) runAnalysis();
    if (window.BeltApp) window.BeltApp.onConfigChange.forEach((fn) => fn(c));
  }

  $("profileSel").addEventListener("change", (e) => useProfile(e.target.value));

  // ------------------------------------------------------------------ editor
  const units = () => $("edUnits").value;
  const toDisp = (mm) => (mm == null || mm === "" ? "" : +(units() === "in" ? mm / MM_PER_IN : mm).toFixed(units() === "in" ? 3 : 1));
  const toMm = (v) => (v === "" || isNaN(v) ? null : units() === "in" ? v * MM_PER_IN : v);
  const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

  function bearingKind(b) {
    if (!b) return "none";
    if (b.designation != null) return "catalog";
    if (b.ball_dia_mm && b.pitch_dia_mm) return "full";
    return b.n ? "count" : "none";
  }

  function pulleyRow(name, p) {
    const b = (p.bearings || [])[0];
    const kind = bearingKind(b);
    const opts = Object.keys(catalog).map((d) => `<option ${b && String(b.designation) === d ? "selected" : ""}>${d}</option>`).join("");
    const div = document.createElement("div");
    div.className = "prow";
    div._extra = (p.bearings || []).slice(1);      // extra bearings: kept, not editable here
    div._bname = (b && b.name) || "bearing";
    div.innerHTML = `
      <div class="row">
        <input type="text" class="pName" value="${esc(name)}" placeholder="name, e.g. alternator" aria-label="pulley name">
        <input type="number" class="pDia" step="any" min="0" value="${toDisp(p.dia_mm)}" aria-label="diameter">
        <span class="muted unitLbl"></span>
        <button class="xbtn pDel" title="remove">✕</button>
      </div>
      <div class="row" style="margin-top:4px">
        <label><input type="radio" name="edDriver" class="pDrv" ${p.driver ? "checked" : ""}> drives belt</label>
        <label><input type="checkbox" class="pPh" ${p.placeholder ? "checked" : ""}> not measured</label>
        <label>Bearing
          <select class="pBk">
            <option value="none" ${kind === "none" ? "selected" : ""}>none / unknown</option>
            <option value="catalog" ${kind === "catalog" ? "selected" : ""}>size from list</option>
            <option value="count" ${kind === "count" ? "selected" : ""}>ball count only</option>
            <option value="full" ${kind === "full" ? "selected" : ""}>full geometry</option>
          </select></label>
      </div>
      <div class="row bfields" style="margin-top:4px">
        <select class="pDes" aria-label="bearing size">${opts}</select>
        <label class="fN">balls <input type="number" class="pN" min="1" step="1" value="${b && b.n ? b.n : ""}"></label>
        <label class="fG">ball Ø mm <input type="number" class="pD" step="any" value="${kind === "full" ? b.ball_dia_mm : ""}"></label>
        <label class="fG">pitch Ø mm <input type="number" class="pP" step="any" value="${kind === "full" ? b.pitch_dia_mm : ""}"></label>
      </div>`;
    const sync = () => {
      const k = div.querySelector(".pBk").value;
      div.querySelector(".pDes").classList.toggle("hidden", k !== "catalog");
      div.querySelector(".fN").classList.toggle("hidden", !(k === "count" || k === "full"));
      div.querySelectorAll(".fG").forEach((e) => e.classList.toggle("hidden", k !== "full"));
    };
    div.querySelector(".pBk").addEventListener("change", sync);
    div.querySelector(".pDel").addEventListener("click", () => div.remove());
    sync();
    return div;
  }

  function fillEditor(raw) {
    $("edName").value = raw.label && !["Default profile", "Generic example"].includes(raw.label) ? raw.label : "";
    $("edCyl").value = String(raw.engine.cylinders || 6);
    $("edStrokes").value = raw.engine.strokes || 4;
    $("edBelt").value = toDisp(raw.belt.length_mm);
    $("edBeltPh").checked = !!raw.belt.placeholder;
    const slip = raw.slip_band_pct || [-3, 0];
    $("edSlipLo").value = slip[0]; $("edSlipHi").value = slip[1];
    const box = $("edPulleys");
    box.innerHTML = "";
    for (const [name, p] of Object.entries(raw.pulleys)) box.appendChild(pulleyRow(name, p));
    updateUnitLabels();
    $("edError").textContent = "";
  }

  function updateUnitLabels() {
    document.querySelectorAll(".unitLbl").forEach((e) => { e.textContent = units(); });
  }

  // Convert displayed lengths when the unit selector changes.
  let lastUnits = "in";
  $("edUnits").addEventListener("change", () => {
    const f = lastUnits === "in" && units() === "mm" ? MM_PER_IN : lastUnits === "mm" && units() === "in" ? 1 / MM_PER_IN : 1;
    for (const el of [$("edBelt"), ...document.querySelectorAll(".pDia")]) {
      if (el.value !== "") el.value = +(parseFloat(el.value) * f).toFixed(units() === "in" ? 3 : 1);
    }
    lastUnits = units();
    updateUnitLabels();
  });

  function readEditor() {
    const raw = {
      label: $("edName").value.trim() || "My vehicle",
      engine: { cylinders: parseInt($("edCyl").value, 10), strokes: parseInt($("edStrokes").value, 10) || 4 },
      belt: { length_mm: toMm(parseFloat($("edBelt").value)), placeholder: $("edBeltPh").checked },
      pulleys: {},
      slip_band_pct: [parseFloat($("edSlipLo").value) || 0, parseFloat($("edSlipHi").value) || 0],
    };
    const rows = [...document.querySelectorAll("#edPulleys .prow")];
    if (!rows.length) throw new Error("add at least one pulley");
    for (const row of rows) {
      const name = row.querySelector(".pName").value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!name) throw new Error("every pulley needs a name");
      if (raw.pulleys[name]) throw new Error(`two pulleys are named “${name}”`);
      const dia = toMm(parseFloat(row.querySelector(".pDia").value));
      if (!dia || dia <= 0) throw new Error(`enter a diameter for “${name}”`);
      const p = { dia_mm: +dia.toFixed(2) };
      if (row.querySelector(".pDrv").checked) p.driver = true;
      if (row.querySelector(".pPh").checked) p.placeholder = true;
      const k = row.querySelector(".pBk").value, bn = row._bname;
      let b = null;
      if (k === "catalog") b = { name: bn, designation: row.querySelector(".pDes").value };
      else if (k === "count" || k === "full") {
        const n = parseInt(row.querySelector(".pN").value, 10);
        if (!n) throw new Error(`enter the ball count for “${name}”`);
        b = { name: bn, n };
        if (k === "full") {
          const d = parseFloat(row.querySelector(".pD").value), P2 = parseFloat(row.querySelector(".pP").value);
          if (!(d > 0) || !(P2 > d)) throw new Error(`“${name}”: ball Ø and a larger pitch Ø are needed`);
          b.ball_dia_mm = d; b.pitch_dia_mm = P2;
        }
      }
      const bearings = [...(b ? [b] : []), ...row._extra];
      if (bearings.length) p.bearings = bearings;
      raw.pulleys[name] = p;
    }
    const nDrv = Object.values(raw.pulleys).filter((q) => q.driver).length;
    if (nDrv !== 1) throw new Error("Tick “drives belt” on exactly one pulley (the crank).");
    if (!raw.belt.length_mm) throw new Error("Enter the belt length (it's printed on the belt or its box).");
    if (raw.belt.length_mm) raw.belt.length_mm = +raw.belt.length_mm.toFixed(1);
    if (!raw.belt.placeholder) delete raw.belt.placeholder;
    P.resolve(raw, catalog);   // throws a readable error if invalid
    return raw;
  }

  function openEditor(raw) {
    $("edUnits").value = "in"; lastUnits = "in";
    fillEditor(raw);
    $("editor").classList.remove("hidden");
    $("editor").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  $("editBtn").addEventListener("click", () => {
    const saved = localStorage.getItem(KEY_CUSTOM);
    openEditor(saved ? JSON.parse(saved) : profiles.example);
  });
  $("edFromCur").addEventListener("click", () => fillEditor(cfg));
  $("edAdd").addEventListener("click", () => {
    $("edPulleys").appendChild(pulleyRow("", { dia_mm: null }));
    updateUnitLabels();
  });
  $("edCancel").addEventListener("click", () => $("editor").classList.add("hidden"));

  $("edSave").addEventListener("click", () => {
    try {
      const raw = readEditor();
      localStorage.setItem(KEY_CUSTOM, JSON.stringify(raw));
      refreshCustomOption();
      useProfile("custom");
      $("edError").textContent = "";
      $("editor").classList.add("hidden");
    } catch (err) { $("edError").textContent = err.message; }
  });

  $("edDownload").addEventListener("click", () => {
    try {
      const raw = readEditor();
      const blob = new Blob([JSON.stringify(raw, null, 1) + "\n"], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = (raw.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "my-vehicle") + ".json";
      a.click();
      $("edError").textContent = "";
    } catch (err) { $("edError").textContent = err.message; }
  });

  $("edLoad").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const raw = JSON.parse(await f.text());
      P.resolve(raw, catalog);
      $("edUnits").value = "mm"; lastUnits = "mm";
      fillEditor(raw);
      $("edError").textContent = "Loaded: check the values, then Save & use.";
    } catch (err) { $("edError").textContent = "Could not load: " + err.message; }
    e.target.value = "";
  });

  // --------------------------------------------------------------- RPM, table
  const rpm = () => Math.max(100, parseFloat($("rpm").value) || 700);
  $("rpm").addEventListener("input", () => { $("rpmSlider").value = $("rpm").value; renderTable(); });
  $("rpmSlider").addEventListener("input", () => { $("rpm").value = $("rpmSlider").value; renderTable(); });
  $("comp").addEventListener("change", () => { renderTable(); if (lastAudio) runAnalysis(); });

  const fl = (ln) => (ln.approx ? "~" : "") + (ln.placeholder ? "*" : "");
  const visible = (ln) => { const c = $("comp").value; return !c || c === "reference" || ln.component === c || ln.component === "engine"; };

  function renderTable() {
    if (!cfg) return;
    const rows = P.predict(cfg, rpm()).filter(visible).map((ln) => {
      const band = Math.abs(ln.hi - ln.lo) > 1e-9 ? `${ln.lo.toFixed(1)}–${ln.hi.toFixed(1)}` : "";
      return `<tr><td><span class="swatch" style="background:${colors[ln.component]}"></span>${ln.component}</td>
        <td>${ln.label}</td><td class="num">${ln.hz.toFixed(1)}</td><td class="num">${band}</td><td>${fl(ln)}</td></tr>`;
    });
    $("predTable").innerHTML = `<tr><th>component</th><th>line</th><th>Hz</th><th>band</th><th></th></tr>` + rows.join("");
  }

  // ------------------------------------------------------------------- tabs
  function tab(which) {
    $("paneFile").classList.toggle("hidden", which !== "file");
    $("paneLive").classList.toggle("hidden", which !== "live");
    $("tabFile").classList.toggle("secondary", which !== "file");
    $("tabLive").classList.toggle("secondary", which !== "live");
  }
  $("tabFile").addEventListener("click", () => tab("file"));
  $("tabLive").addEventListener("click", () => tab("live"));

  // ---------------------------------------------------------------- plotting
  function setupCanvas(cv) {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 600, h = parseInt(cv.getAttribute("height"), 10);
    cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + "px";
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function plotSpectrum(cv, f, p, opts) {
    const { ctx, w, h } = setupCanvas(cv);
    const L = 42, R = 8, T = 18, B = 26, pw = w - L - R, ph = h - T - B;
    const xmin = opts.xlog ? 10 : 0, xmax = opts.xmax;
    const X = opts.xlog ? (v) => L + pw * Math.log10(v / xmin) / Math.log10(xmax / xmin)
                        : (v) => L + pw * (v - xmin) / (xmax - xmin);
    const db = [];
    for (let i = 0; i < f.length; i++) if (f[i] >= xmin && f[i] <= xmax) db.push(10 * Math.log10(Math.max(p[i], 1e-30)));
    const ymax = Math.max(...db) + 3, ymin = Math.max(Math.min(...db), ymax - 80);
    const Y = (v) => T + ph * (1 - (v - ymin) / (ymax - ymin));

    ctx.clearRect(0, 0, w, h);
    ctx.font = "11px system-ui"; ctx.fillStyle = "#333";
    ctx.fillText(opts.title, L, 12);
    // predicted bands
    for (const ln of opts.lines || []) {
      if (ln.hi < xmin || ln.lo > xmax) continue;
      let x0 = X(Math.max(ln.lo, xmin)), x1 = X(Math.min(ln.hi, xmax));
      if (x1 - x0 < 2) { const c = (x0 + x1) / 2; x0 = c - 1; x1 = c + 1; }
      ctx.globalAlpha = ln.approx ? 0.18 : 0.35;
      ctx.fillStyle = colors[ln.component] || "#999";
      ctx.fillRect(x0, T, x1 - x0, ph);
    }
    ctx.globalAlpha = 1;
    // axes
    ctx.strokeStyle = "#bbb"; ctx.strokeRect(L, T, pw, ph);
    ctx.fillStyle = "#555";
    const ticks = opts.xlog ? [10, 30, 100, 300, 1000, 3000, 10000, 20000].filter((t) => t <= xmax)
                            : Array.from({ length: 6 }, (_, i) => Math.round(xmin + i * (xmax - xmin) / 5));
    for (const t of ticks) {
      if (X(t) > w - 40) continue;  // leave room for the unit label
      ctx.fillText(t >= 1000 ? t / 1000 + "k" : String(t), X(t) - 8, h - 8);
    }
    ctx.fillText("Hz", w - 22, h - 8);
    for (let k = 0; k <= 4; k++) { const v = ymin + k * (ymax - ymin) / 4; ctx.fillText(v.toFixed(0), 4, Y(v) + 4); }
    // trace
    ctx.strokeStyle = "#111"; ctx.lineWidth = 1; ctx.beginPath();
    let first = true;
    for (let i = 0; i < f.length; i++) {
      if (f[i] < xmin || f[i] > xmax) continue;
      const v = Math.max(10 * Math.log10(Math.max(p[i], 1e-30)), ymin);
      if (first) { ctx.moveTo(X(f[i]), Y(v)); first = false; } else ctx.lineTo(X(f[i]), Y(v));
    }
    ctx.stroke();
    for (const m of opts.markers || []) {
      if (m.hz < xmin || m.hz > xmax) continue;
      ctx.fillStyle = m.color; ctx.beginPath();
      const x = X(m.hz), y = Y(Math.max(m.db, ymin));
      ctx.moveTo(x - 4, y - 8); ctx.lineTo(x + 4, y - 8); ctx.lineTo(x, y - 2); ctx.fill();
    }
  }

  // ---------------------------------------------------------------- analysis
  // Session: every clip loaded or recorded on this page (kept in memory only). A clip named
  // reference_<rpm>rpm_<date> is the reference spot; the others are compared with it.
  let session = [];                 // {name, x, fs}
  const anaCache = new Map();       // name -> {key, res}

  function addClip(name, x, fs) {
    session = session.filter((c) => c.name !== name).concat([{ name, x, fs }]);
    anaCache.delete(name);
    lastAudio = { x, fs, name };
    renderSessionBar(name);
  }

  function renderSessionBar(selected) {
    $("sessionBar").classList.toggle("hidden", !session.length);
    $("clipSel").innerHTML = session.map((c) => {
      const m = A.clipMeta(c.name);
      return `<option value="${esc(c.name)}">${esc(c.name.replace(/\.wav$/i, ""))}${m.is_reference ? " (reference)" : ""}</option>`;
    }).join("");
    if (selected) $("clipSel").value = selected;
    const refs = session.filter((c) => A.clipMeta(c.name).is_reference).length;
    $("sessionInfo").textContent = `${session.length} clip${session.length > 1 ? "s" : ""}, ` +
      (refs ? `${refs} reference` : "no reference yet");
  }

  $("wavFile").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    let last = null;
    for (const f of files) {
      $("wavName").textContent = "decoding " + f.name + "…";
      try {
        const { x, fs } = await A.decodeFile(f);
        addClip(f.name, x, fs);
        last = f.name;
      } catch (err) {
        $("wavName").textContent = "Could not read " + f.name + ": " + err.message;
      }
    }
    e.target.value = "";
    if (!last) return;
    $("wavName").textContent = `analyzing ${session.length} clip${session.length > 1 ? "s" : ""}…`;
    await new Promise((r) => setTimeout(r, 30));      // let the message paint before the work
    showClip(last);
    $("wavName").textContent = files.length > 1 ? `${files.length} files added` : last;
  });

  $("clipSel").addEventListener("change", () => showClip($("clipSel").value));
  $("clipClear").addEventListener("click", () => {
    session = []; anaCache.clear(); lastAudio = null;
    renderSessionBar(); $("results").classList.add("hidden");
  });

  // Select a clip: take RPM and component from its name, then analyze the session.
  function showClip(name) {
    const c = session.find((s) => s.name === name);
    if (!c) return;
    lastAudio = c;
    $("clipSel").value = name;
    const meta = A.parseName(name);
    if (meta.rpm) { $("rpm").value = meta.rpm; $("rpmSlider").value = meta.rpm; }
    const comp = A.normalizeComponent(meta.component, cfg);
    if (comp && (cfg.pulleys[comp] || A.isReference(comp))) $("comp").value = A.isReference(comp) ? "reference" : comp;
    renderTable();
    runAnalysis();
  }

  // Clips named <component>_<rpm>rpm use their own name; others use the RPM and component
  // fields (which follow the selected clip).
  function analyzeCached(c, selected) {
    const meta = A.parseName(c.name);
    const r = meta.rpm || (selected ? rpm() : null), comp = meta.component || (selected ? $("comp").value : null);
    if (!r) return null;
    const key = `${r}|${comp}`;
    const hit = anaCache.get(c.name);
    if (hit && hit.key === key) return hit.res;
    const res = A.analyze(c.x, c.fs, cfg, r, comp || null);
    anaCache.set(c.name, { key, res });
    return res;
  }

  function runAnalysis() {
    if (!lastAudio) return;
    const { fs, name } = lastAudio;
    const clips = [];
    for (const c of session) {
      const res = analyzeCached(c, c.name === name);
      if (!res) continue;
      const meta = A.clipMeta(c.name);
      meta.rpm = meta.rpm || res.rpm.stated_rpm;
      meta.is_reference = A.isReference(res.component);
      clips.push({ name: c.name, meta, res });
    }
    const pairs = A.pairReferences(clips.map((c) => c.meta));
    clips.forEach((c, i) => {
      if (pairs.has(i)) A.applyReference(c.res, clips[pairs.get(i)].res, clips[pairs.get(i)].name, cfg);
      else if (c.res.reference) A.clearReference(c.res, cfg);
    });
    const cur = clips.find((c) => c.name === name);
    if (!cur) return;
    const res = cur.res;
    renderSession(clips.length > 1 ? A.sessionSummary(clips, cfg) : null);
    $("results").classList.remove("hidden");
    const r = res.rpm;
    $("resMeta").textContent = `${name} · ${fs} Hz · ${res.duration_s.toFixed(1)} s · stated ${r.stated_rpm.toFixed(0)} RPM, ` +
      (r.trusted ? `estimated ${r.estimated_rpm.toFixed(0)}` : "estimate n/a") + ` · component ${res.component || "?"}`;
    $("findings").innerHTML = res.findings.map((fd) => `<li class="${fd.level}">${fd.text}</li>`).join("");
    const lines = res.lines.filter(visible);
    plotSpectrum($("cvLow"), res.psd.f, res.psd.p, { xmax: 500, lines, title: `PSD 0–500 Hz, bands at ${r.rpm_used.toFixed(0)} RPM` });
    if (res.env) {
      plotSpectrum($("cvEnv"), res.env.f, res.env.p, {
        xmax: 400, title: "Envelope spectrum (bearing view)",
        lines: lines.filter((ln) => ["BPFO", "BPFI", "BSF", "FTF", "shaft"].includes(ln.kind)),
      });
    }
    plotSpectrum($("cvFull"), res.psd.f, res.psd.p, {
      xmax: fs / 2, xlog: true, title: "PSD full range (red ▼ = unmatched tone ≥ 1 kHz: squeal candidate)",
      markers: res.psdPeaks.map((pk) => ({ hz: pk.hz, db: pk.db,
        color: !pk.matches.length && !pk.comb && pk.hz >= cfg.analysis.squeal_min_hz ? "#b42318" : "#1f5fbf" })),
    });
    const hasRef = !!res.reference;
    const refCell = (pk) => !hasRef ? "" : pk.ref_verdict
      ? `<td class="v-${pk.ref_verdict}">${pk.ref_verdict} ${pk.ref_delta_db >= 0 ? "+" : ""}${pk.ref_delta_db.toFixed(0)}</td>` : "<td>–</td>";
    const row = (src, pk) => `<tr><td>${src}</td><td class="num">${pk.hz.toFixed(1)}</td><td class="num">${pk.prom_db.toFixed(1)}</td>
      <td>${pk.matches.slice(0, 2).map(A.tag).join("; ") || (pk.comb ? "comb" : "–")}</td>${refCell(pk)}</tr>`;
    $("peakTable").innerHTML = `<tr><th>spectrum</th><th>Hz</th><th>dB↑</th><th>matches</th>${hasRef ? "<th>vs ref (dB)</th>" : ""}</tr>` +
      res.psdPeaks.map((pk) => row("PSD", pk)).join("") + res.envPeaks.map((pk) => row("envelope", pk)).join("");
  }

  function renderSession(sm) {
    $("sessionCard").classList.toggle("hidden", !sm);
    if (sm) $("sessionBody").innerHTML = sessionHtml(sm);
  }

  function sessionHtml(sm) {
    // the group heading already gives date and RPM: show "pspump-cold", "reference_take2"
    const short = (n) => esc(n.replace(/\.wav$/i, "").replace(/_\d+(?:\.\d+)?rpm/i, "").replace(/_?\d{4}-\d{2}-\d{2}/, ""));
    const W = 'style="white-space:normal;word-break:break-word"';
    const flagTxt = (f) => (f.type === "squeal" ? `squeal ${f.hz.toFixed(0)} Hz` : `${f.bearing} ${f.kind}`) +
      (f.verdict ? ` <b class="v-${f.verdict}">${f.verdict}</b>` : "");
    return sm.groups.map((g) => {
      const head = [g.date || "undated", g.condition || "", `~${Math.round(g.rpm)} RPM`].filter(Boolean).join(" · ");
      const rows = g.clips.map((c) => {
        const own = c.flags.filter((f) => f.type === "squeal" || f.component === c.component);
        return `<tr><td ${W}>${short(c.clip)}</td>
          <td>${c.reference ? "reference" : c.paired_with ? "paired" : "<span class='muted'>none</span>"}</td>
          <td ${W}>${own.map(flagTxt).join("; ") || "–"}${own.length < c.flags.length ? ` <span class="muted">(+${c.flags.length - own.length} on other parts)</span>` : ""}</td></tr>`;
      }).join("");
      const tones = g.tones.map((t) => `<p style="margin:8px 0 4px"><b>Squeal ${t.hz.toFixed(0)} Hz.</b> ${esc(t.text)}</p>
        <table><tr><th>clip</th><th>dB above background</th></tr>${t.levels.map((d) =>
          `<tr><td ${W}>${short(d.clip)}${d.reference ? " (ref)" : ""}</td><td class="num">${d.db.toFixed(1)}</td></tr>`).join("")}</table>`).join("");
      const notes = g.notes.map((n) => `<li class="warn">${esc(n)}</li>`).join("");
      return `<h3 style="margin:10px 0 4px;font-size:15px">${esc(head)}</h3>
        <div class="scroll"><table><tr><th>clip</th><th>reference</th><th>flags</th></tr>${rows}</table></div>
        ${tones || "<p class='muted'>No squeal tones in this group.</p>"}${notes ? `<ul class="findings">${notes}</ul>` : ""}`;
    }).join("");
  }

  // ----------------------------------------------------------------- live mic
  let ac = null, analyser = null, stream = null, rafId = null, recBuf = null, recNode = null;

  $("micStart").addEventListener("click", async () => {
    if (ac) { stopMic(); return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
    } catch (err) { alert("Microphone not available: " + err.message + "\n(The page needs HTTPS and mic permission.)"); return; }
    ac = new (window.AudioContext || window.webkitAudioContext)();
    const src = ac.createMediaStreamSource(stream);
    analyser = ac.createAnalyser();
    analyser.fftSize = 16384; analyser.smoothingTimeConstant = 0;
    src.connect(analyser);
    recNode = ac.createScriptProcessor(4096, 1, 1);
    recNode.onaudioprocess = (ev) => {
      if (!recBuf) return;
      recBuf.chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      recBuf.n += ev.inputBuffer.length;
      if (recBuf.n >= recBuf.target) finishRecording();
    };
    src.connect(recNode); recNode.connect(ac.destination);
    $("micStart").textContent = "Stop mic"; $("micRec").disabled = false;
    drawLive();
  });

  function stopMic() {
    cancelAnimationFrame(rafId);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (ac) ac.close();
    ac = analyser = stream = recNode = null; recBuf = null;
    $("micStart").textContent = "Start mic"; $("micRec").disabled = true; $("micRec").textContent = "Record 15 s";
  }

  function drawLive() {
    const cv = $("liveCanvas");
    if (cv.width !== Math.round(cv.clientWidth * (window.devicePixelRatio || 1))) setupCanvas(cv);
    const dpr = window.devicePixelRatio || 1, ctx = cv.getContext("2d");
    const w = cv.width / dpr, h = cv.height / dpr, fmax = parseFloat($("fmax").value);
    const data = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(data);
    const binHz = ac.sampleRate / analyser.fftSize;
    // scroll left 2 px and paint the new column
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(cv, -2 * dpr, 0); ctx.restore();
    for (let y = 0; y < h; y++) {
      const f0 = fmax * (1 - (y + 1) / h), f1 = fmax * (1 - y / h);
      let m = -140;
      for (let k = Math.floor(f0 / binHz); k <= Math.ceil(f1 / binHz) && k < data.length; k++) m = Math.max(m, data[k]);
      const v = Math.min(1, Math.max(0, (m + 110) / 80));
      ctx.fillStyle = `hsl(${260 - 220 * v}, 90%, ${8 + 52 * v}%)`;
      ctx.fillRect(w - 2, y, 2, 1);
    }
    // predicted lines as ticks at the right edge + labels
    for (const ln of P.predict(cfg, rpm()).filter(visible)) {
      if (ln.hz > fmax) continue;
      const y = h * (1 - ln.hz / fmax);
      ctx.fillStyle = colors[ln.component]; ctx.fillRect(w - 10, y - 1, 8, 2);
    }
    if (recBuf) { ctx.fillStyle = "#b42318"; ctx.beginPath(); ctx.arc(10, 10, 5, 0, 7); ctx.fill(); }
    rafId = requestAnimationFrame(drawLive);
  }

  $("micRec").addEventListener("click", () => {
    if (!ac || recBuf) return;
    recBuf = { chunks: [], n: 0, target: Math.round(15 * ac.sampleRate) };
    $("micRec").textContent = "Recording…"; $("micRec").disabled = true;
  });

  function finishRecording() {
    const { chunks, n } = recBuf;
    recBuf = null;
    const x = new Float64Array(n);
    let o = 0;
    for (const c of chunks) { x.set(c.subarray(0, Math.min(c.length, n - o)), o); o += c.length; if (o >= n) break; }
    const fs = ac.sampleRate;
    const comp = $("comp").value || "unknown";
    const date = new Date().toISOString().slice(0, 10);
    const cond = $("micCond").value;
    let name = `${comp.replace(/_/g, "")}${cond ? "-" + cond : ""}_${Math.round(rpm())}rpm_${date}.wav`;
    for (let k = 2; session.some((c) => c.name === name); k++)       // keep earlier takes
      name = `${comp.replace(/_/g, "")}${cond ? "-" + cond : ""}_${Math.round(rpm())}rpm_${date}_take${k}.wav`;
    const blob = A.encodeWav(x, fs);
    const url = URL.createObjectURL(blob);
    $("recOut").innerHTML = `<a class="btn secondary" href="${url}" download="${name}">Save ${name}</a>`;
    A.normalize(x);
    addClip(name, x, fs);
    $("micRec").textContent = "Record 15 s"; $("micRec").disabled = false;
    runAnalysis();
  }

  // Shared state for advanced.js
  window.BeltApp = {
    getConfig: () => cfg, getRpm: rpm, getComponent: () => $("comp").value,
    getLastAudio: () => lastAudio, getColors: () => colors, isVisible: visible, sessionHtml,
    onConfigChange: [],
  };

  fetch("version.json").then((r) => (r.ok ? r.json() : null)).then((v) => {
    $("version").textContent = v ? `version ${v.commit} · built ${v.built}` : "development build";
  }).catch(() => { $("version").textContent = "development build"; });

  init().catch((e) => { $("cfgLabel").textContent = "config error: " + e.message; });
})();
