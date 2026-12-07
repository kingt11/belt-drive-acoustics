// UI glue for index.html: config handling, prediction table, WAV analysis plots, live mic.
(function () {
  "use strict";
  const P = window.BeltPhysics, A = window.BeltAnalyze;
  const $ = (id) => document.getElementById(id);
  const STORE = "beltAcoustics.config";
  const PALETTE = ["#1f77b4", "#d62728", "#2ca02c", "#9467bd", "#ff7f0e", "#8c564b", "#e377c2", "#17becf", "#7f7f7f", "#bcbd22"];

  let cfg = null, lastAudio = null, colors = {};

  // ------------------------------------------------------------------ config
  async function loadConfig() {
    const saved = localStorage.getItem(STORE);
    if (saved) {
      try { setConfig(JSON.parse(saved), false); return; } catch (e) { localStorage.removeItem(STORE); }
    }
    const r = await fetch("example-config.json");
    setConfig(await r.json(), false);
  }

  function setConfig(c, persist) {
    if (!c.pulleys || !c.engine || !c.belt) throw new Error("not a vehicle config");
    cfg = c;
    c.analysis = Object.assign({ envelope_band_hz: [2000, 8000], match_tolerance_pct: 2, squeal_min_hz: 1000, rpm_search_pct: 20 }, c.analysis || {});
    if (persist) localStorage.setItem(STORE, JSON.stringify(c));
    const comps = ["engine", "belt", ...Object.keys(c.pulleys)];
    colors = {};
    comps.forEach((k, i) => { colors[k] = PALETTE[i % PALETTE.length]; });
    $("cfgLabel").textContent = `Config: ${c.label || "unnamed"}${persist || localStorage.getItem(STORE) ? "" : " (generic example)"}`;
    const sel = $("comp"), cur = sel.value;
    sel.innerHTML = `<option value="">All components</option>` +
      Object.keys(c.pulleys).map((k) => `<option value="${k}">${k}</option>`).join("");
    if (cur && c.pulleys[cur]) sel.value = cur;
    renderTable();
    if (lastAudio) runAnalysis();
  }

  $("cfgFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { setConfig(JSON.parse(await f.text()), true); }
    catch (err) { alert("Could not load config: " + err.message); }
    e.target.value = "";
  });
  $("cfgReset").addEventListener("click", async () => { localStorage.removeItem(STORE); await loadConfig(); });

  // --------------------------------------------------------------- RPM, table
  const rpm = () => Math.max(100, parseFloat($("rpm").value) || 700);
  $("rpm").addEventListener("input", () => { $("rpmSlider").value = $("rpm").value; renderTable(); });
  $("rpmSlider").addEventListener("input", () => { $("rpm").value = $("rpmSlider").value; renderTable(); });
  $("comp").addEventListener("change", () => { renderTable(); if (lastAudio) runAnalysis(); });

  const fl = (ln) => (ln.approx ? "~" : "") + (ln.placeholder ? "*" : "");
  const visible = (ln) => { const c = $("comp").value; return !c || ln.component === c || ln.component === "engine"; };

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
  $("wavFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    $("wavName").textContent = "decoding " + f.name + "…";
    try {
      const { x, fs } = await A.decodeFile(f);
      lastAudio = { x, fs, name: f.name };
      const meta = A.parseName(f.name);
      if (meta.rpm) { $("rpm").value = meta.rpm; $("rpmSlider").value = meta.rpm; }
      const comp = A.normalizeComponent(meta.component, cfg);
      if (comp && cfg.pulleys[comp]) $("comp").value = comp;
      renderTable();
      $("wavName").textContent = f.name;
      runAnalysis();
    } catch (err) {
      $("wavName").textContent = "Could not read file: " + err.message;
    }
    e.target.value = "";
  });

  function runAnalysis() {
    const { x, fs, name } = lastAudio;
    const res = A.analyze(x, fs, cfg, rpm(), $("comp").value || A.parseName(name).component);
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
    const row = (src, pk) => `<tr><td>${src}</td><td class="num">${pk.hz.toFixed(1)}</td><td class="num">${pk.prom_db.toFixed(1)}</td>
      <td>${pk.matches.slice(0, 2).map(A.tag).join("; ") || (pk.comb ? "comb" : "–")}</td></tr>`;
    $("peakTable").innerHTML = `<tr><th>spectrum</th><th>Hz</th><th>dB↑</th><th>matches</th></tr>` +
      res.psdPeaks.map((pk) => row("PSD", pk)).join("") + res.envPeaks.map((pk) => row("envelope", pk)).join("");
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
    const name = `${comp.replace(/_/g, "")}_${Math.round(rpm())}rpm_${date}.wav`;
    const blob = A.encodeWav(x, fs);
    const url = URL.createObjectURL(blob);
    $("recOut").innerHTML = `<a class="btn secondary" href="${url}" download="${name}">Save ${name}</a>`;
    A.normalize(x);
    lastAudio = { x, fs, name };
    $("micRec").textContent = "Record 15 s"; $("micRec").disabled = false;
    runAnalysis();
  }

  loadConfig().catch((e) => { $("cfgLabel").textContent = "config error: " + e.message; });
})();
