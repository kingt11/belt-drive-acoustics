// Advanced analysis: runs belt_acoustics/webapi.py through BeltPy (Pyodide) and draws the
// results with Plotly. Clips and history stay in this browser.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const App = window.BeltApp, Py = window.BeltPy, A = window.BeltAnalyze;
  const PLOTLY_URL = "https://cdn.jsdelivr.net/npm/plotly.js-dist-min@2.35.2/plotly.min.js";
  const KEY_HIST = "beltAcoustics.history";
  const PCFG = { responsive: true, displaylogo: false, scrollZoom: true,
                 modeBarButtonsToRemove: ["lasso2d", "select2d", "toImage"] };
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const DEFECT = ["BPFO", "BPFI", "BSF", "FTF"];

  let clips = [];          // {id, name, data, wf}
  let seq = 0;

  // ------------------------------------------------------------------ startup
  function loadScript(src) {
    return new Promise((res, rej) => {
      if (window.Plotly) return res();
      const s = document.createElement("script");
      s.src = src; s.onload = res; s.onerror = () => rej(new Error("could not load " + src));
      document.head.appendChild(s);
    });
  }

  $("advStart").addEventListener("click", async () => {
    const st = (t) => { $("advStatus").textContent = t; };
    $("advStart").disabled = true;
    try {
      await Promise.all([loadScript(PLOTLY_URL), Py.init(st)]);
      $("advStart").classList.add("hidden");
      $("advBody").classList.remove("hidden");
      renderCaveat();
      refreshHistComp();
      renderHistory();
    } catch (e) {
      st("Could not start: " + e.message + ". Check your connection and try again.");
      $("advStart").disabled = false;
    }
  });

  // -------------------------------------------------------------------- clips
  async function addClip(name, bytes) {
    const id = "c" + (++seq);
    const meta = A.parseName(name);
    const row = { id, name, data: null, wf: true };
    clips.push(row);
    renderClips(`analyzing ${name}…`);
    try {
      await Py.writeFile(`/tmp/clips/${id}.wav`, bytes);
      row.data = await Py.call("analyze_clip", {
        clip_id: id, path: `/tmp/clips/${id}.wav`, cfg_json: JSON.stringify(App.getConfig()),
        rpm: meta.rpm || App.getRpm(), component: meta.component || App.getComponent() || null, name,
        date: (name.match(/\d{4}-\d{2}-\d{2}/) || [new Date().toISOString().slice(0, 10)])[0],
      });
      saveHistory(row.data.summary);
    } catch (e) {
      clips = clips.filter((c) => c !== row);
      alert(`Could not analyze ${name}: ${e.message}`);
    }
    renderClips();
    refreshSelectors();
    await refreshSession();
    if (row.data) { $("specClip").value = id; renderSpectrum(); }
  }

  // Pair clips with reference clips and refresh their findings + the Session pane.
  async function refreshSession() {
    const ok = clips.filter((c) => c.data);
    if (!ok.length) { $("sessBody").innerHTML = "<p class='muted'>Add clips to compare spots.</p>"; return; }
    try {
      const r = await Py.call("session", { clip_ids: ok.map((c) => c.id) });
      for (const u of r.clips) {
        const c = clips.find((x) => x.id === u.clip_id);
        if (c && c.data) Object.assign(c.data, { findings: u.findings, reference: u.reference,
                                                 psd_peaks: u.psd_peaks, env_peaks: u.env_peaks });
      }
      $("sessBody").innerHTML = App.sessionHtml(r.summary);
    } catch (e) {
      $("sessBody").innerHTML = `<p class="muted">Session summary failed: ${esc(e.message)}</p>`;
    }
  }

  $("advFiles").addEventListener("change", async (e) => {
    for (const f of [...e.target.files]) await addClip(f.name, new Uint8Array(await f.arrayBuffer()));
    e.target.value = "";
  });

  $("advAddLast").addEventListener("click", async () => {
    const la = App.getLastAudio();
    if (!la) return alert("Analyze or record a clip above first.");
    const blob = A.encodeWav(la.x, la.fs);
    await addClip(la.name, new Uint8Array(await blob.arrayBuffer()));
  });

  function renderClips(busy) {
    const rows = clips.filter((c) => c.data).map((c) => {
      const d = c.data;
      return `<tr><td style="white-space:normal;word-break:break-all">${esc(d.name.replace(/\.wav$/i, ""))}</td>
        <td class="num">${Math.round(d.rpm.rpm_used)}${d.rpm.trusted ? "" : "?"}</td>
        <td><input type="checkbox" data-wf="${c.id}" ${c.wf ? "checked" : ""} aria-label="use in waterfall"></td>
        <td><button class="xbtn" data-del="${c.id}" aria-label="remove">✕</button></td></tr>`;
    });
    $("advClips").innerHTML = (rows.length ? `<tr><th>clip</th><th>RPM</th><th title="use in waterfall">wf</th><th></th></tr>` + rows.join("") : "") +
      (busy ? `<tr><td colspan="4" class="muted">${esc(busy)}</td></tr>` : "");
    $("advClips").querySelectorAll("[data-wf]").forEach((cb) => cb.addEventListener("change", () => {
      clips.find((c) => c.id === cb.dataset.wf).wf = cb.checked;
    }));
    $("advClips").querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
      clips = clips.filter((c) => c.id !== b.dataset.del);
      Py.call("forget", { clip_id: b.dataset.del }).catch(() => {});
      renderClips(); refreshSelectors();
      refreshSession().then(renderSpectrum);
    }));
  }

  function refreshSelectors() {
    const ok = clips.filter((c) => c.data);
    const opts = ok.map((c) => `<option value="${c.id}">${esc(c.data.name)}</option>`).join("");
    for (const id of ["specClip", "baseOld", "baseNew"]) {
      const sel = $(id), cur = sel.value;
      sel.innerHTML = opts;
      if (ok.some((c) => c.id === cur)) sel.value = cur;
    }
    if (ok.length >= 2 && $("baseOld").value === $("baseNew").value) {
      const byDate = [...ok].sort((a, b) => String(a.data.date).localeCompare(String(b.data.date)));
      $("baseOld").value = byDate[0].id;
      $("baseNew").value = byDate[byDate.length - 1].id;
    }
    refreshHistComp();
  }

  // --------------------------------------------------------------------- tabs
  document.querySelectorAll("#adv .tabs button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("#adv .tabs button").forEach((x) => x.classList.toggle("secondary", x !== b));
    document.querySelectorAll(".advPane").forEach((p) => p.classList.toggle("hidden", p.id !== "pane-" + b.dataset.pane));
    if (b.dataset.pane === "hist") renderHistory();
    window.dispatchEvent(new Event("resize"));   // let Plotly size hidden plots
  }));

  // ----------------------------------------------------------------- spectrum
  function bandShapes(lines, xmax) {
    const colors = App.getColors();
    return lines.filter((ln) => App.isVisible(ln) && ln.hz <= xmax).map((ln) => {
      let x0 = ln.lo, x1 = ln.hi;
      if (x1 - x0 < xmax / 2000) { const c = ln.hz, w = Math.max(xmax / 4000, 0.15); x0 = c - w; x1 = c + w; }
      return { type: "rect", xref: "x", yref: "paper", x0, x1, y0: 0, y1: 1, layer: "below",
               line: { width: 0 }, fillcolor: colors[ln.component] || "#999", opacity: ln.approx ? 0.15 : 0.3 };
    });
  }

  function bandHoverTrace(lines, xmax, ymin) {
    const vis = lines.filter((ln) => App.isVisible(ln) && ln.hz <= xmax);
    return { x: vis.map((l) => l.hz), y: vis.map(() => ymin), mode: "markers", type: "scatter",
             marker: { size: 6, color: vis.map((l) => App.getColors()[l.component] || "#999"), symbol: "line-ns-open" },
             text: vis.map((l) => `${l.component}: ${l.label}${l.approx ? " ~" : ""}${l.placeholder ? " *" : ""}`),
             hovertemplate: "%{text}<br>%{x:.1f} Hz<extra>predicted</extra>", showlegend: false };
  }

  function peakTrace(peaks, name, color) {
    return { x: peaks.map((p) => p.hz), y: peaks.map((p) => p.db), mode: "markers", type: "scatter", name,
             marker: { symbol: "triangle-down", size: 9, color },
             text: peaks.map((p) => (p.matches.length ? p.matches.join("<br>") : p.comb ? "part of a comb" : "no match") +
                                    `<br>${p.prom_db.toFixed(1)} dB above baseline` +
                                    (p.ref_verdict ? `<br>${p.ref_verdict} (${p.ref_delta_db >= 0 ? "+" : ""}${p.ref_delta_db.toFixed(0)} dB vs reference)` : "")),
             hovertemplate: "%{x:.1f} Hz<br>%{text}<extra></extra>" };
  }

  function renderSpectrum() {
    const c = clips.find((x) => x.id === $("specClip").value && x.data);
    if (!c || !window.Plotly) { if (window.Plotly) { Plotly.purge("plotSpec"); Plotly.purge("plotEnv"); } return; }
    const d = c.data, log = $("specLog").checked;
    $("specFindings").innerHTML = d.findings.map((f) =>
      `<li class="${/^(BEARING|SQUEAL)/.test(f) ? "bad" : /^(Could not|High-frequency|Weak)/.test(f) ? "warn" : /^(No reference|Compared with|This is a reference)/.test(f) ? "info" : "ok"}">${esc(f)}</li>`).join("");
    const xmax = log ? d.fs / 2 : 1000;
    const ymin = Math.min(...d.psd.db);
    Plotly.react("plotSpec", [
      { x: d.psd.f, y: d.psd.db, type: "scatter", mode: "lines", line: { width: 1, color: "#111" }, name: "PSD", hovertemplate: "%{x:.1f} Hz, %{y:.1f} dB<extra></extra>" },
      bandHoverTrace(d.lines, xmax, ymin),
      peakTrace(d.psd_peaks, "peaks", "#1f5fbf"),
    ], {
      title: { text: `PSD at ${Math.round(d.rpm.rpm_used)} RPM`, font: { size: 13 } }, margin: { l: 45, r: 10, t: 30, b: 40 },
      xaxis: log ? { type: "log", title: "Hz", range: [1, Math.log10(d.fs / 2)] } : { title: "Hz", range: [0, xmax] },
      yaxis: { title: "dB" }, shapes: bandShapes(d.lines, xmax), showlegend: false, dragmode: "zoom",
    }, PCFG);
    if (d.env) {
      const emax = 500, eymin = Math.min(...d.env.db);
      const lines = d.lines.filter((l) => DEFECT.includes(l.kind) || l.kind === "shaft");
      Plotly.react("plotEnv", [
        { x: d.env.f, y: d.env.db, type: "scatter", mode: "lines", line: { width: 1, color: "#111" }, hovertemplate: "%{x:.1f} Hz, %{y:.1f} dB<extra></extra>" },
        bandHoverTrace(lines, emax, eymin),
        peakTrace(d.env_peaks, "peaks", "#b42318"),
      ], {
        title: { text: "Envelope spectrum (bearing view)", font: { size: 13 } }, margin: { l: 45, r: 10, t: 30, b: 40 },
        xaxis: { title: "Hz", range: [0, emax] }, yaxis: { title: "dB" }, shapes: bandShapes(lines, emax), showlegend: false,
      }, PCFG);
    }
  }
  // ---------------------------------------------------------------- calibrate
  $("calRun").addEventListener("click", async () => {
    const ok = clips.filter((c) => c.data);
    if (!ok.length) return alert("Add clips first: each pulley at two or more RPMs.");
    $("calTable").innerHTML = "<tr><td class='muted'>fitting…</td></tr>"; $("calNotes").innerHTML = "";
    try {
      const r = await Py.call("calibrate", { clip_ids: ok.map((c) => c.id) });
      const cls = { confident: "ok", tentative: "warn", "no evidence": "muted", "not recorded": "muted" };
      $("calTable").innerHTML = `<tr><th>pulley</th><th>config mm</th><th>fits like mm</th><th>change</th><th>verdict</th><th>evidence</th></tr>` +
        r.pulleys.map((p) => `<tr><td>${esc(p.component)}</td><td class="num">${p.current_dia_mm}</td>
          <td class="num">${p.suggested_dia_mm ?? "–"}</td><td class="num">${p.change_pct == null ? "–" : (p.change_pct >= 0 ? "+" : "") + p.change_pct.toFixed(1) + " %"}</td>
          <td class="${cls[p.verdict] || ""}">${esc(p.verdict)}</td>
          <td>${p.harmonics_found} peaks, ${p.speeds_with_evidence} speed(s)</td></tr>`).join("");
      const notes = r.pulleys.filter((p) => p.verdict !== "not recorded").flatMap((p) => p.notes.map((n) => `<b>${esc(p.component)}:</b> ${esc(n)}`));
      if (r.skipped_untrusted_rpm.length) notes.push("Not used (RPM not confirmed from the firing frequency): " + esc(r.skipped_untrusted_rpm.join(", ")));
      notes.push("Sizes are effective sizes relative to the configured crank size (pitch line and average slip included). Use a confident one in “Edit my vehicle”, or send it on to update the site profile.");
      $("calNotes").innerHTML = notes.map((n) => `<li>${n}</li>`).join("");
    } catch (e) {
      $("calTable").innerHTML = `<tr><td>Calibration failed: ${esc(e.message)}</td></tr>`;
    }
  });

  $("specClip").addEventListener("change", renderSpectrum);
  $("specLog").addEventListener("change", renderSpectrum);
  App.onConfigChange.push(() => { if (clips.length) renderSpectrum(); });

  // ----------------------------------------------------------------- baseline
  const CAVEAT_FALLBACK = [
    "A baseline comparison is a guide, not a measurement standard. Two clips can differ for reasons that have nothing to do with wear:",
    "probe position and contact pressure", "engine speed, load and temperature",
    "phone placement in the stethoscope tube", "background noise",
    "Changes under 6 dB are treated as normal variation. Re-record and check a change repeats before trusting it.",
  ];
  function renderCaveat(list = CAVEAT_FALLBACK) {
    $("baseCaveat").innerHTML = `<b>Read this first.</b> ${esc(list[0])}<ul>` +
      list.slice(1, -1).map((t) => `<li>${esc(t)}</li>`).join("") + `</ul>${esc(list[list.length - 1])}`;
  }

  $("baseRun").addEventListener("click", async () => {
    const oldId = $("baseOld").value, newId = $("baseNew").value;
    if (!oldId || !newId || oldId === newId) return alert("Pick two different clips: the older one as baseline.");
    $("baseHeadline").textContent = "comparing…";
    try {
      const r = await Py.call("compare", { cur_id: newId, base_id: oldId });
      renderCaveat(r.caveats);
      $("baseHeadline").textContent = r.headline;
      $("baseNotes").innerHTML = r.notes.map((n) => `<li>${esc(n)}</li>`).join("");
      const v = r.views.env || r.views.psd, key = r.views.env ? "env" : "psd";
      const fc = r.rpm.current / 60;
      const hz = v.order.map((o) => o * fc);
      Plotly.react("plotBaseOverlay", [
        { x: v.order, y: v.baseline_db, name: "baseline", type: "scatter", mode: "lines", line: { width: 1, color: "#999" },
          customdata: hz, hovertemplate: "order %{x:.2f} (%{customdata:.0f} Hz now)<br>%{y:.1f} dB<extra>baseline</extra>" },
        { x: v.order, y: v.current_db, name: "current", type: "scatter", mode: "lines", line: { width: 1, color: "#111" },
          customdata: hz, hovertemplate: "order %{x:.2f} (%{customdata:.0f} Hz now)<br>%{y:.1f} dB<extra>current</extra>" },
      ], {
        title: { text: `${key === "env" ? "Envelope spectrum" : "PSD"}: baseline vs current (level-matched)`, font: { size: 13 } },
        margin: { l: 45, r: 10, t: 30, b: 40 }, xaxis: { title: "order (× crank speed)", range: [0, 25] }, yaxis: { title: "dB" },
        legend: { orientation: "h", y: -0.25 },
      }, PCFG);
      const vd = r.variation_db, grewAll = [...(r.views.psd ? r.views.psd.grew.map((g) => ({ ...g, s: "PSD" })) : []),
                                             ...(r.views.env ? r.views.env.grew.map((g) => ({ ...g, s: "envelope" })) : [])];
      const g = v.grew;
      Plotly.react("plotBaseDiff", [
        { x: v.order, y: v.diff_db, type: "scatter", mode: "lines", line: { width: 1, color: "#1f5fbf" }, customdata: hz,
          hovertemplate: "order %{x:.2f} (%{customdata:.0f} Hz now)<br>%{y:+.1f} dB<extra></extra>" },
        { x: g.map((p) => p.order), y: g.map((p) => p.delta_db), type: "scatter", mode: "markers+text",
          marker: { color: "#b42318", size: 9 }, text: g.map((p) => `+${p.delta_db.toFixed(0)}`), textposition: "top center",
          hovertext: g.map((p) => `${p.hz_now.toFixed(1)} Hz now: ${p.matches.join("; ") || "no match"}`), hoverinfo: "text" },
      ], {
        title: { text: "Change vs baseline (dB)", font: { size: 13 } }, margin: { l: 45, r: 10, t: 30, b: 40 },
        xaxis: { title: "order (× crank speed)", range: [0, 25] }, yaxis: { title: "dB change", zeroline: true }, showlegend: false,
        shapes: [{ type: "rect", xref: "paper", x0: 0, x1: 1, y0: -vd, y1: vd, fillcolor: "#999", opacity: 0.15, line: { width: 0 }, layer: "below" }],
        annotations: [{ xref: "paper", x: 1, y: vd, xanchor: "right", yanchor: "bottom", showarrow: false,
                        text: `±${vd} dB: normal clip-to-clip variation`, font: { size: 10, color: "#666" } }],
      }, PCFG);
      $("baseTable").innerHTML = grewAll.length
        ? `<tr><th>spectrum</th><th>Hz now</th><th>order</th><th>+dB</th><th>matches</th></tr>` + grewAll.map((p) =>
          `<tr><td>${p.s}</td><td class="num">${p.hz_now.toFixed(1)}</td><td class="num">${p.order.toFixed(2)}</td>
           <td class="num">${p.delta_db.toFixed(1)}</td><td>${esc(p.matches.join("; ") || "–")}</td></tr>`).join("")
        : "";
    } catch (e) { $("baseHeadline").textContent = "Comparison failed: " + e.message; }
  });

  // ---------------------------------------------------------------- waterfall
  $("wfRun").addEventListener("click", async () => {
    const ids = clips.filter((c) => c.data && c.wf).map((c) => c.id);
    const comp = App.getComponent() || null;
    try {
      const r = await Py.call("waterfall", { clip_ids: ids, component: comp });
      $("wfNotes").innerHTML = r.notes.map((n) => `<li>${esc(n)}</li>`).join("");
      const STEP = 45, traces = [], colors = App.getColors();
      const median = (a) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
      r.traces.forEach((t, i) => {
        traces.push({ x: t.f, y: t.db.map((v) => v + i * STEP), type: "scatter", mode: "lines", line: { width: 1, color: "#111" },
                      name: `${Math.round(t.rpm)} RPM`, customdata: t.db,
                      hovertemplate: `${Math.round(t.rpm)} RPM<br>%{x:.1f} Hz, %{customdata:.1f} dB<extra></extra>` });
      });
      // predicted-line trajectories: same label joined across the stacked traces
      const labels = {};
      r.traces.forEach((t, i) => {
        const base = median(t.db) + i * STEP;   // on the trace's own noise floor
        for (const ln of t.lines) {
          if (!(DEFECT.includes(ln.kind) || ln.kind === "shaft" || ln.kind === "firing")) continue;
          if (ln.harmonic > 1) continue;
          const k = `${ln.component}: ${ln.label}`;
          (labels[k] = labels[k] || { comp: ln.component, x: [], y: [] });
          labels[k].x.push(ln.hz); labels[k].y.push(base);
        }
      });
      for (const [k, v] of Object.entries(labels)) {
        traces.push({ x: v.x, y: v.y, type: "scatter", mode: "lines+markers", name: k,
                      line: { dash: "dot", width: 1.5, color: colors[v.comp] || "#999" }, marker: { size: 5 },
                      hovertemplate: `${k}<br>%{x:.1f} Hz<extra>predicted</extra>` });
      }
      Plotly.react("plotWf", traces, {
        title: { text: "RPM waterfall (offset spectra)", font: { size: 13 } }, margin: { l: 45, r: 10, t: 30, b: 40 },
        xaxis: { title: "Hz", range: [0, 500] }, yaxis: { title: "dB + offset", showticklabels: false },
        legend: { orientation: "h", y: -0.2, font: { size: 10 } },
      }, PCFG);
      $("wfTable").innerHTML = r.tracks.length
        ? `<tr><th>Hz @ ${Math.round(r.tracks[0].rpm_ref)} RPM</th><th>order</th><th>spectrum</th><th>verdict</th><th>matches</th></tr>` +
          r.tracks.map((t) => `<tr><td class="num">${t.hz_ref.toFixed(1)}</td><td class="num">${t.order.toFixed(2)}</td><td>${t.spectrum}</td>
            <td class="${t.verdict.startsWith("moves") ? "bad" : ""}">${esc(t.verdict)} (${t.scales}/${t.of})</td>
            <td>${esc(t.matches.join("; ") || "–")}</td></tr>`).join("")
        : "";
    } catch (e) { $("wfNotes").innerHTML = `<li>Waterfall failed: ${esc(e.message)}</li>`; }
  });

  // ------------------------------------------------------------------ history
  const loadHist = () => { try { return JSON.parse(localStorage.getItem(KEY_HIST)) || []; } catch (e) { return []; } };
  function saveHistory(s) {
    if (!s) return;
    const h = loadHist().filter((x) => !(x.name === s.name && x.date === s.date));
    const { clip_id, ...rest } = s;
    h.push(rest);
    localStorage.setItem(KEY_HIST, JSON.stringify(h));
    refreshHistComp();
  }
  function refreshHistComp() {
    const comps = [...new Set(loadHist().map((s) => s.component || "unknown"))];
    const sel = $("histComp"), cur = sel.value;
    sel.innerHTML = comps.map((c) => `<option>${esc(c)}</option>`).join("");
    if (comps.includes(cur)) sel.value = cur;
  }
  function renderHistory() {
    if (!window.Plotly) return;
    const comp = $("histComp").value;
    const rows = loadHist().filter((s) => (s.component || "unknown") === comp && s.date)
      .sort((a, b) => a.date.localeCompare(b.date));
    const keys = [...new Set(rows.flatMap((s) => Object.keys(s.defect_env_db || {})))];
    const colors = ["#1f77b4", "#d62728", "#2ca02c", "#9467bd", "#ff7f0e", "#8c564b"];
    const traces = keys.map((k, i) => ({
      x: rows.map((s) => s.date), y: rows.map((s) => (s.defect_env_db || {})[k] ?? null), name: k.split(": ")[1] || k,
      type: "scatter", mode: "lines+markers", line: { color: colors[i % colors.length] },
      text: rows.map((s) => `${s.name} @ ${Math.round(s.rpm)} RPM`), hovertemplate: "%{x}<br>%{y:.1f} dB<br>%{text}<extra>%{fullData.name}</extra>",
    }));
    const flagged = rows.filter((s) => (s.flags || []).length);
    if (flagged.length) traces.push({ x: flagged.map((s) => s.date), y: flagged.map(() => 0), mode: "markers", type: "scatter",
      name: "flagged", marker: { symbol: "x", size: 10, color: "#b42318" }, text: flagged.map((s) => s.flags.join(", ")),
      hovertemplate: "%{x}: %{text}<extra></extra>" });
    Plotly.react("plotHist", traces, {
      title: { text: rows.length ? `${comp}: envelope level at defect frequencies` : "No history yet for this component", font: { size: 13 } },
      margin: { l: 45, r: 10, t: 30, b: 40 }, xaxis: { title: "date", type: "date" },
      yaxis: { title: "dB above local baseline", rangemode: "tozero" }, legend: { orientation: "h", y: -0.25, font: { size: 10 } },
      shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: 10, y1: 10, line: { dash: "dot", color: "#b42318", width: 1 } }],
      annotations: [{ xref: "paper", x: 0, y: 10, xanchor: "left", yanchor: "bottom", showarrow: false,
                      text: "10 dB: 'bearing suspect' level", font: { size: 10, color: "#b42318" } }],
    }, PCFG);
    $("histTable").innerHTML = rows.length ? `<tr><th>date</th><th>clip</th><th>RPM</th><th>flags</th></tr>` + rows.map((s) =>
      `<tr><td>${esc(s.date)}</td><td>${esc(s.name)}</td><td class="num">${Math.round(s.rpm)}</td><td>${esc((s.flags || []).join(", ") || "–")}</td></tr>`).join("") : "";
  }
  $("histComp").addEventListener("change", renderHistory);
  $("histClear").addEventListener("click", () => {
    if (confirm("Delete the history stored in this browser?")) { localStorage.removeItem(KEY_HIST); refreshHistComp(); renderHistory(); }
  });
  $("histExport").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(loadHist(), null, 1)], { type: "application/json" }));
    a.download = "belt-history.json"; a.click();
  });
  $("histImport").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const add = JSON.parse(await f.text());
      if (!Array.isArray(add)) throw new Error("not a history file");
      const h = loadHist();
      for (const s of add) if (!h.some((x) => x.name === s.name && x.date === s.date)) h.push(s);
      localStorage.setItem(KEY_HIST, JSON.stringify(h));
      refreshHistComp(); renderHistory();
    } catch (err) { alert("Could not import: " + err.message); }
    e.target.value = "";
  });
})();
