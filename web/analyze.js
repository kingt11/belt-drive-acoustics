// Browser-side signal analysis: WAV parsing, FFT, Welch PSD, envelope spectrum,
// peak finding, RPM estimate, peak matching and findings. Follows the same rules as
// belt_acoustics/analyze.py (thresholds below), simplified where noted.
(function (root) {
  "use strict";
  const P = root.BeltPhysics || (typeof require !== "undefined" ? require("./physics.js") : null);

  const DEFECT_KINDS = ["BPFO", "BPFI", "BSF", "FTF"];
  const TARGET_RES_HZ = 0.5;
  const BASELINE_BINS = 31;
  const PEAK_MIN_DB = 6.0;
  const SQUEAL_MIN_DB = 15.0;
  const RPM_MIN_PROM_DB = 6.0;
  const BEARING_STRONG_DB = 10.0;
  const COMB_MIN_SPACING_HZ = 20.0;
  const ENV_MAX_HZ = 1000.0;
  const LOCAL_DB = 6.0;          // see analyze.py: reference comparison thresholds
  const SHARED_DB = 3.0;
  const REF_RPM_TOL = 0.15;
  const REFERENCE_NAMES = ["reference", "ref"];

  // ------------------------------------------------------------------ WAV I/O
  function parseWav(buf) {
    const dv = new DataView(buf);
    const str = (o, n) => String.fromCharCode(...new Uint8Array(buf, o, n));
    if (str(0, 4) !== "RIFF" || str(8, 4) !== "WAVE") return null;
    let off = 12, fmt = null, data = null;
    while (off + 8 <= dv.byteLength) {
      const id = str(off, 4), size = dv.getUint32(off + 4, true);
      if (id === "fmt ") {
        fmt = { format: dv.getUint16(off + 8, true), ch: dv.getUint16(off + 10, true),
                fs: dv.getUint32(off + 12, true), bits: dv.getUint16(off + 22, true) };
        if (fmt.format === 0xfffe && size >= 26) fmt.format = dv.getUint16(off + 32, true);
      } else if (id === "data") {
        data = { off: off + 8, size: Math.min(size, dv.byteLength - off - 8) };
      }
      off += 8 + size + (size & 1);
    }
    if (!fmt || !data) return null;
    const bps = fmt.bits / 8, n = Math.floor(data.size / (bps * fmt.ch));
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let c = 0; c < fmt.ch; c++) {
        const o = data.off + (i * fmt.ch + c) * bps;
        let v;
        if (fmt.format === 3) v = bps === 4 ? dv.getFloat32(o, true) : dv.getFloat64(o, true);
        else if (bps === 2) v = dv.getInt16(o, true) / 32768;
        else if (bps === 3) { let t = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getInt8(o + 2) << 16); v = t / 8388608; }
        else if (bps === 4) v = dv.getInt32(o, true) / 2147483648;
        else v = (dv.getUint8(o) - 128) / 128;
        s += v;
      }
      x[i] = s / fmt.ch;
    }
    return { x, fs: fmt.fs };
  }

  async function decodeFile(file) {
    const buf = await file.arrayBuffer();
    let r = parseWav(buf);
    if (!r) {  // other formats: let the browser decode (resampled to its own rate)
      const ctx = new (root.AudioContext || root.webkitAudioContext)();
      const ab = await ctx.decodeAudioData(buf.slice(0));
      const ch0 = ab.getChannelData(0), x = new Float64Array(ch0.length);
      for (let c = 0; c < ab.numberOfChannels; c++) {
        const d = ab.getChannelData(c);
        for (let i = 0; i < x.length; i++) x[i] += d[i] / ab.numberOfChannels;
      }
      r = { x, fs: ab.sampleRate };
      ctx.close();
    }
    normalize(r.x);
    return r;
  }

  function normalize(x) {
    let m = 0, pk = 0;
    for (let i = 0; i < x.length; i++) m += x[i];
    m /= x.length || 1;
    for (let i = 0; i < x.length; i++) { x[i] -= m; pk = Math.max(pk, Math.abs(x[i])); }
    if (pk > 0) for (let i = 0; i < x.length; i++) x[i] /= pk;
    return x;
  }

  function encodeWav(samples, fs) {
    const n = samples.length, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, fs, true); dv.setUint32(28, fs * 2, true); dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true); w(36, "data"); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
    return new Blob([buf], { type: "audio/wav" });
  }

  // ---------------------------------------------------------------------- FFT
  function fft(re, im, inverse = false) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  const pow2floor = (v) => 2 ** Math.floor(Math.log2(Math.max(v, 256)));

  function nperseg(n, fs) {
    return Math.min(2 ** Math.round(Math.log2(fs / TARGET_RES_HZ)), pow2floor(n));
  }

  // Welch PSD, Hann window, 50 % overlap, density scaling (matches scipy.signal.welch).
  function welch(x, fs, nper) {
    nper = nper || nperseg(x.length, fs);
    const step = nper >> 1, win = new Float64Array(nper);
    let wss = 0;
    for (let i = 0; i < nper; i++) { win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / nper); wss += win[i] * win[i]; }
    const nb = nper / 2 + 1, p = new Float64Array(nb);
    const re = new Float64Array(nper), im = new Float64Array(nper);
    let segs = 0;
    for (let s = 0; s + nper <= x.length; s += step) {
      let m = 0;
      for (let i = 0; i < nper; i++) m += x[s + i];
      m /= nper;
      for (let i = 0; i < nper; i++) { re[i] = (x[s + i] - m) * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < nb; k++) p[k] += re[k] * re[k] + im[k] * im[k];
      segs++;
    }
    const scale = 1 / (fs * wss * Math.max(segs, 1));
    const f = new Float64Array(nb);
    for (let k = 0; k < nb; k++) {
      p[k] *= scale * (k === 0 || k === nb - 1 ? 1 : 2);
      f[k] = k * fs / nper;
    }
    return { f, p };
  }

  // Envelope via the analytic signal, band-limited in the frequency domain
  // (brick-wall band-pass; the Python version uses a Butterworth filter).
  function envelope(x, fs, band) {
    const lo = band[0], hi = Math.min(band[1], 0.45 * fs);
    if (lo >= hi) return null;
    const N = 2 ** Math.ceil(Math.log2(x.length));
    const re = new Float64Array(N), im = new Float64Array(N);
    re.set(x);
    fft(re, im);
    for (let k = 0; k < N; k++) {
      const fk = k * fs / N;
      const keep = k > 0 && k < N / 2 && fk >= lo && fk <= hi;
      re[k] = keep ? 2 * re[k] : 0; im[k] = keep ? 2 * im[k] : 0;
    }
    fft(re, im, true);
    const env = new Float64Array(x.length);
    let m = 0;
    for (let i = 0; i < x.length; i++) { env[i] = Math.hypot(re[i], im[i]); m += env[i]; }
    m /= x.length;
    for (let i = 0; i < x.length; i++) env[i] -= m;
    return env;
  }

  function envelopeSpectrum(x, fs, band) {
    const env = envelope(x, fs, band);
    if (!env) return null;
    const { f, p } = welch(env, fs);
    let n = 0;
    while (n < f.length && f[n] <= ENV_MAX_HZ) n++;
    return { f: f.slice(0, n), p: p.slice(0, n) };
  }

  // ------------------------------------------------------------- peaks, whiten
  function medianFilter(a, size) {
    const h = size >> 1, out = new Float64Array(a.length), w = [];
    for (let i = 0; i < a.length; i++) {
      w.length = 0;
      for (let j = i - h; j <= i + h; j++) w.push(a[Math.min(Math.max(j, 0), a.length - 1)]);
      w.sort((u, v) => u - v);
      out[i] = w[h];
    }
    return out;
  }

  function whitenDb(p) {
    const db = new Float64Array(p.length);
    for (let i = 0; i < p.length; i++) db[i] = 10 * Math.log10(Math.max(p[i], 1e-30));
    const base = medianFilter(db, BASELINE_BINS), rel = new Float64Array(p.length);
    for (let i = 0; i < p.length; i++) rel[i] = db[i] - base[i];
    return { db, rel };
  }

  function localMaxima(rel, minDb) {
    const idx = [];
    for (let i = 1; i < rel.length - 1; i++)
      if (rel[i] >= minDb && rel[i] > rel[i - 1] && rel[i] >= rel[i + 1]) idx.push(i);
    return idx;
  }

  function findPeaks(f, p, fmin, fmax, top, minDb = PEAK_MIN_DB) {
    const { db, rel } = whitenDb(p);
    const df = f[1] - f[0];
    let idx = localMaxima(rel, minDb).filter((i) => f[i] >= fmin && f[i] <= fmax);
    idx.sort((a, b) => rel[b] - rel[a]);
    return idx.slice(0, top).map((i) => {
      let fi = f[i];
      const a = db[i - 1], b = db[i], c = db[i + 1], d = a - 2 * b + c;
      if (d !== 0) fi = f[i] + 0.5 * (a - c) / d * df;
      return { hz: fi, db: db[i], prom_db: rel[i] };
    });
  }

  function prominenceAt(f, rel, hz) {
    if (hz <= f[0] || hz >= f[f.length - 1]) return 0;
    const i = Math.round(hz / (f[1] - f[0]));
    let m = -Infinity;
    for (let j = Math.max(i - 1, 0); j < Math.min(i + 2, rel.length); j++) m = Math.max(m, rel[j]);
    return m;
  }

  function estimateRpm(f, p, stated, cfg) {
    const eng = cfg.engine, pct = (cfg.analysis.rpm_search_pct || 20) / 100;
    const { rel } = whitenDb(p);
    const H = [1, 2, 3, 4];
    let best = stated, bestScore = -1;
    for (let k = 0; k <= 800; k++) {
      const r = stated * (1 - pct) + k * (2 * pct * stated) / 800;
      const f1 = P.firingHz(r, eng.cylinders, eng.strokes || 4);
      const s = H.reduce((acc, h) => acc + Math.max(prominenceAt(f, rel, f1 * h), 0), 0);
      if (s > bestScore) { bestScore = s; best = r; }
    }
    const f1 = P.firingHz(best, eng.cylinders, eng.strokes || 4);
    const proms = H.map((h) => prominenceAt(f, rel, f1 * h));
    const trusted = Math.max(...proms) >= RPM_MIN_PROM_DB;
    return { stated_rpm: stated, estimated_rpm: trusted ? best : null,
             rpm_used: trusted ? best : stated, trusted, firing_hz: f1, harmonic_prom_db: proms };
  }

  function matchPeak(hz, lines, tolPct, minAbs) {
    return lines
      .filter((ln) => hz >= ln.lo * (1 - tolPct / 100) - minAbs && hz <= ln.hi * (1 + tolPct / 100) + minAbs)
      .sort((a, b) => Math.abs(hz - a.hz) / a.hz - Math.abs(hz - b.hz) / b.hz);
  }

  const tag = (ln) => `${ln.component}: ${ln.label}${ln.approx ? " ~" : ""}${ln.placeholder ? " *" : ""}`;

  const FNAME_RE = /^([A-Za-z0-9_-]+?)_(\d+(?:\.\d+)?)rpm/i;
  function parseName(name) {
    const m = FNAME_RE.exec(name.replace(/\.[^.]+$/, ""));
    return m ? { component: m[1].toLowerCase().replace(/[-_](cold|warm|hot)$/, ""), rpm: parseFloat(m[2]) } : {};
  }
  const isReference = (c) => !!c && REFERENCE_NAMES.includes(c.toLowerCase().replace(/[^a-z0-9]/g, ""));
  function clipMeta(name) {
    const stem = name.replace(/\.[^.]+$/, "");
    const out = Object.assign({}, parseName(name));
    const c = /(?:^|[-_])(cold|warm|hot)(?=$|[-_])/i.exec(stem), d = /\d{4}-\d{2}-\d{2}/.exec(stem);
    out.condition = c ? c[1].toLowerCase() : null;
    out.date = d ? d[0] : null;
    out.is_reference = isReference(out.component);
    return out;
  }
  function normalizeComponent(name, cfg) {
    if (!name) return null;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    return Object.keys(cfg.pulleys).find((k) => k.toLowerCase().replace(/[^a-z0-9]/g, "") === key) || name;
  }

  // ----------------------------------------------------------------- analysis
  function analyze(x, fs, cfg, rpm, component) {
    const { f, p } = welch(x, fs);
    const df = f[1] - f[0];
    const rinfo = estimateRpm(f, p, rpm, cfg);
    const lines = P.predict(cfg, rinfo.rpm_used);
    const tol = cfg.analysis.match_tolerance_pct;

    const psdPeaks = findPeaks(f, p, 5, 0.95 * fs / 2, 20);
    psdPeaks.forEach((pk) => { pk.matches = matchPeak(pk.hz, lines, tol, 1.5 * df); });

    const es = envelopeSpectrum(x, fs, cfg.analysis.envelope_band_hz);
    let envPeaks = [];
    if (es) {
      envPeaks = findPeaks(es.f, es.p, 2, ENV_MAX_HZ, 15);
      const edf = es.f[1] - es.f[0];
      envPeaks.forEach((pk) => { pk.matches = matchPeak(pk.hz, lines, tol, 1.5 * edf); });
    }

    const { rel } = whitenDb(p);
    const allHz = localMaxima(rel, PEAK_MIN_DB).map((i) => f[i]);
    const spacings = envPeaks.filter((pk) => pk.hz >= COMB_MIN_SPACING_HZ && pk.prom_db >= 10).map((pk) => pk.hz);
    psdPeaks.forEach((pk) => {
      pk.comb = false;
      for (const sp of spacings) {
        const w = Math.max(2 * df, 0.01 * sp);
        if (allHz.some((h) => Math.abs(h - (pk.hz + sp)) < w || Math.abs(h - (pk.hz - sp)) < w)) {
          pk.comb = true; pk.comb_spacing_hz = sp; break;
        }
      }
    });

    const res = { fs, duration_s: x.length / fs, component: normalizeComponent(component, cfg),
                  rpm: rinfo, lines, psd: { f, p }, env: es, psdPeaks, envPeaks,
                  psdRel: rel, envRel: es ? whitenDb(es.p).rel : null, reference: null, flags: [] };
    res.findings = interpret(res, cfg);
    return res;
  }

  // ---------------------------------------------------------------- reference
  // Port of the reference comparison in analyze.py (level_at, apply_reference, pairing,
  // session summary): levels are dB above each clip's own background.
  function levelAt(res, kind, hz) {
    const s = kind === "psd" ? { f: res.psd.f, rel: res.psdRel } : res.env ? { f: res.env.f, rel: res.envRel } : null;
    if (!s || !s.rel) return null;
    const w = Math.max(2 * (s.f[1] - s.f[0]), 0.01 * hz);
    let m = -Infinity;
    for (let i = 0; i < s.f.length; i++) if (s.f[i] >= hz - w && s.f[i] <= hz + w) m = Math.max(m, s.rel[i]);
    return m === -Infinity ? null : Math.max(m, 0);
  }
  const verdict = (d) => (d >= LOCAL_DB ? "local" : d <= SHARED_DB ? "shared" : "unclear");

  function clearReference(res, cfg) {
    for (const pk of res.psdPeaks.concat(res.envPeaks)) { delete pk.ref_db; delete pk.ref_delta_db; delete pk.ref_verdict; }
    res.reference = null;
    res.findings = interpret(res, cfg);
  }

  function applyReference(res, ref, refName, cfg) {
    clearReference(res, cfg);
    const ratio = ref.rpm.rpm_used / res.rpm.rpm_used;
    for (const [kind, peaks] of [["psd", res.psdPeaks], ["env", res.envPeaks]]) {
      for (const pk of peaks) {
        const rotating = kind === "env" || pk.matches.length > 0;
        const lvl = levelAt(ref, kind, rotating ? pk.hz * ratio : pk.hz);
        if (lvl === null) continue;
        pk.ref_db = lvl; pk.ref_delta_db = pk.prom_db - lvl; pk.ref_verdict = verdict(pk.ref_delta_db);
      }
    }
    res.reference = { name: refName, rpm: ref.rpm.rpm_used, rpm_ratio: ratio };
    res.findings = interpret(res, cfg);
  }

  function pairReferences(metas) {
    const refs = metas.map((m, i) => i).filter((i) => metas[i].is_reference && metas[i].rpm);
    const out = new Map();
    metas.forEach((m, i) => {
      if (m.is_reference || !m.rpm) return;
      const c = refs.filter((j) => metas[j].date === m.date && metas[j].condition === m.condition &&
                                   Math.abs(metas[j].rpm - m.rpm) <= REF_RPM_TOL * m.rpm);
      if (c.length) out.set(i, c.reduce((a, b) => (Math.abs(metas[b].rpm - m.rpm) < Math.abs(metas[a].rpm - m.rpm) ? b : a)));
    });
    return out;
  }

  function refNote(v, d) {
    if (!v) return "";
    if (v === "local") return ` [LOCAL: ${d.toFixed(0)} dB stronger here than at the reference]`;
    if (v === "shared") return " [SHARED: about as strong at the reference spot, so it is engine-wide or carried from another part]";
    return ` [UNCLEAR: ${d.toFixed(0)} dB stronger here than at the reference]`;
  }

  const isSqueal = (pk, cfg) => pk.hz >= cfg.analysis.squeal_min_hz && pk.prom_db >= SQUEAL_MIN_DB && !pk.matches.length && !pk.comb;

  // clips: [{name, res, meta}] -> same shape as analyze.session_summary
  function sessionSummary(clips, cfg) {
    const order = clips.map((c, i) => i).sort((a, b) => {
      const ka = [clips[a].meta.date || "", clips[a].meta.condition || ""], kb = [clips[b].meta.date || "", clips[b].meta.condition || ""];
      return ka[0].localeCompare(kb[0]) || ka[1].localeCompare(kb[1]) || clips[a].res.rpm.stated_rpm - clips[b].res.rpm.stated_rpm;
    });
    const groups = [];
    for (const i of order) {
      const m = clips[i].meta, r = clips[i].res, g = groups[groups.length - 1];
      if (g && g.date === m.date && g.condition === m.condition && Math.abs(r.rpm.stated_rpm - g.rpm) <= REF_RPM_TOL * g.rpm) g.idx.push(i);
      else groups.push({ date: m.date, condition: m.condition, rpm: r.rpm.stated_rpm, idx: [i] });
    }
    return { local_db: LOCAL_DB, shared_db: SHARED_DB, groups: groups.map((g) => {
      const refs = g.idx.filter((i) => clips[i].meta.is_reference);
      const tones = [];
      for (const i of g.idx) for (const pk of clips[i].res.psdPeaks)
        if (isSqueal(pk, cfg) && !tones.some((t) => Math.abs(pk.hz - t) <= 0.015 * t)) tones.push(pk.hz);
      const toneRows = tones.sort((a, b) => a - b).map((hz) => {
        const levels = g.idx.map((i) => ({ clip: clips[i].name, component: clips[i].res.component,
          reference: refs.includes(i), db: levelAt(clips[i].res, "psd", hz) || 0 })).sort((a, b) => b.db - a.db);
        const margin = levels.length > 1 ? levels[0].db - levels[1].db : null, top = levels[0];
        let text;
        if (margin === null) text = "Only one clip in this session: record the other spots to compare.";
        else if (top.reference) text = "Loudest at the reference spot: the source is probably none of the parts recorded here. Try the other spots, or check the belt itself.";
        else if (margin >= LOCAL_DB) text = `Loudest at ${top.component}, ${margin.toFixed(0)} dB above the next spot: start there.`;
        else text = `About as loud at ${levels.filter((d) => top.db - d.db < LOCAL_DB).map((d) => d.component || d.clip).join(", ")}: these clips can't single out one spot. Re-record those spots with the same probe pressure, or try the water-spray test.`;
        return { hz, levels, margin_db: margin, text };
      });
      const notes = [];
      if (!refs.length) notes.push("No reference clip in this session, so peaks can't be split into local and engine-wide. Record reference_<rpm>rpm_<date>.wav at the start.");
      else if (refs.length > 1) notes.push(`${refs.length} reference clips: if their levels below differ a lot, the engine changed during the session (warming up, idle speed).`);
      return { date: g.date, condition: g.condition, rpm: g.rpm, tones: toneRows, notes,
        clips: g.idx.map((i) => ({ clip: clips[i].name, component: clips[i].res.component, rpm: clips[i].res.rpm.rpm_used,
          reference: refs.includes(i), paired_with: clips[i].res.reference ? clips[i].res.reference.name : null, flags: clips[i].res.flags })) };
    }) };
  }

  // Analyze a set of clips [{name, x, fs, rpm?, component?}], pair references, summarize.
  function analyzeSession(items, cfg) {
    const clips = items.map((it) => {
      const meta = clipMeta(it.name);
      const res = analyze(it.x, it.fs, cfg, it.rpm || meta.rpm, it.component || meta.component);
      meta.is_reference = isReference(res.component);
      return { name: it.name, meta, res };
    });
    for (const [i, j] of pairReferences(clips.map((c) => c.meta))) applyReference(clips[i].res, clips[j].res, clips[j].name, cfg);
    return { clips, summary: sessionSummary(clips, cfg) };
  }

  function interpret(res, cfg) {
    const out = [], r = res.rpm;
    res.flags = [];
    if (r.trusted) {
      const d = 100 * (r.estimated_rpm - r.stated_rpm) / r.stated_rpm;
      out.push({ level: "info", text: `RPM from firing frequency: ${r.estimated_rpm.toFixed(0)} (stated ${r.stated_rpm.toFixed(0)}, ${d >= 0 ? "+" : ""}${d.toFixed(1)} %). Lines use the estimate.` });
    } else {
      out.push({ level: "warn", text: `Could not confirm RPM from the firing frequency; using stated ${r.stated_rpm.toFixed(0)} RPM. Lines may be off by a few %.` });
    }
    if (res.reference) out.push({ level: "info", text: `Compared with reference clip ${res.reference.name} (${res.reference.rpm.toFixed(0)} RPM): LOCAL = at least ${LOCAL_DB} dB stronger here than at the reference, SHARED = about as strong there.` });
    else if (isReference(res.component)) out.push({ level: "info", text: "This is a reference clip: clips from the same session are compared with it." });
    else out.push({ level: "info", text: "No reference clip paired. Record reference_<rpm>rpm_<date>.wav in the same session to tell sounds local to this part from engine-wide ones." });

    const hits = new Map();
    for (const pk of res.envPeaks) {
      const ln = pk.matches.find((m) => DEFECT_KINDS.includes(m.kind));  // closest defect-kind line
      if (!ln) continue;
      const key = `${ln.component}|${ln.label.split(" ")[0]}|${ln.kind}`;
      if (!hits.has(key)) hits.set(key, []);
      hits.get(key).push([pk, ln]);
    }
    const strong = [], weak = [];
    for (const [key, hs] of hits) {
      const [comp, bearing, kind] = key.split("|");
      const topPk = hs.reduce((a, b) => (b[0].prom_db > a[0].prom_db ? b : a))[0], best = topPk.prom_db;
      const desc = hs.sort((a, b) => a[0].hz - b[0].hz)
        .map(([pk, ln]) => `${pk.hz.toFixed(1)} Hz (${ln.label.split(" ").slice(1).join(" ")}, ${pk.prom_db.toFixed(0)} dB)`).join(", ");
      const fl = (hs[0][1].approx ? "~" : "") + (hs[0][1].placeholder ? "*" : "");
      (best >= BEARING_STRONG_DB ? strong : weak).push({ best, comp, bearing, kind, pk: topPk, text: `${comp} ${bearing} ${kind}${fl ? " " + fl : ""}: ${desc}` });
    }
    strong.sort((a, b) => b.best - a.best).forEach((s) => {
      const focus = res.component && s.comp === res.component ? " (probed component)" : "";
      out.push({ level: "bad", text: `BEARING SUSPECT${focus}: envelope peaks match ${s.text}. Confirm at a second RPM: a real defect line moves with RPM.` + refNote(s.pk.ref_verdict, s.pk.ref_delta_db) });
      res.flags.push({ type: "bearing", component: s.comp, bearing: s.bearing, kind: s.kind, hz: s.pk.hz, db: s.best,
                       verdict: s.pk.ref_verdict || null, delta_db: s.pk.ref_delta_db ?? null });
    });
    if (weak.length) out.push({ level: "info", text: `Weak possible defect matches (< ${BEARING_STRONG_DB} dB, often coincidence): ` + weak.map((w) => w.text).join("; ") });
    if (!hits.size && res.env) out.push({ level: "ok", text: "No envelope peaks at bearing defect frequencies." });

    const smin = cfg.analysis.squeal_min_hz;
    const squeal = res.psdPeaks.filter((pk) => pk.hz >= smin && pk.prom_db >= SQUEAL_MIN_DB && !pk.matches.length && !pk.comb);
    if (squeal.length) {
      const top = squeal.reduce((a, b) => (b.prom_db > a.prom_db ? b : a));
      out.push({ level: "bad", text: `SQUEAL: strong tone at ${top.hz.toFixed(0)} Hz (${top.prom_db.toFixed(0)} dB) matches no rotating frequency → likely belt stick-slip (tension, glazing, alignment; try the water-spray test).` + refNote(top.ref_verdict, top.ref_delta_db) });
      res.flags.push({ type: "squeal", hz: top.hz, db: top.prom_db, verdict: top.ref_verdict || null, delta_db: top.ref_delta_db ?? null });
    }
    const combs = [...new Set(res.psdPeaks.filter((pk) => pk.comb && pk.hz >= smin).map((pk) => pk.comb_spacing_hz.toFixed(1)))];
    if (combs.length) out.push({ level: "warn", text: `High-frequency comb (spacing ${combs.join(", ")} Hz) = repetitive impacts ringing the housing.` });
    if (!strong.length && !squeal.length) out.push({ level: "ok", text: "Nothing flagged. Smooth broadband noise is what a healthy component sounds like." });
    return out;
  }

  const api = { parseWav, decodeFile, encodeWav, normalize, fft, welch, envelope, envelopeSpectrum,
                whitenDb, findPeaks, estimateRpm, matchPeak, parseName, normalizeComponent, analyze, tag,
                clipMeta, isReference, levelAt, applyReference, clearReference, pairReferences, sessionSummary,
                analyzeSession, LOCAL_DB, SHARED_DB };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BeltAnalyze = api;
})(typeof self !== "undefined" ? self : this);
