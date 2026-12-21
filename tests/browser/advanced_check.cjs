// End-to-end browser check of the phone page, including Advanced mode.
//
//   node tests/browser/advanced_check.cjs <site-url> <wav-dir> [--local-plotly path]
//
// <site-url>: page URL. Add ?pybridge=local when served by scripts/dev_server.py (CPython),
//   leave it off to run the real in-browser Pyodide engine (needs internet; used in CI).
// <wav-dir>: folder with the demo clips made by tests/browser/make_clips.py.
const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");

(async () => {
  const [url, wavDir] = process.argv.slice(2);
  const li = process.argv.indexOf("--local-plotly");
  const localPlotly = li > 0 ? process.argv[li + 1] : null;
  const shots = process.env.SHOTS_DIR;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  if (localPlotly) {
    await page.route(/plotly.*\.js$/, (r) => r.fulfill({ path: localPlotly, contentType: "text/javascript" }));
  }
  const fail = (msg) => { console.error("FAIL:", msg); process.exitCode = 1; };
  const step = (msg) => console.log("ok  ", msg);

  await page.goto(url);
  await page.waitForFunction(() => /Vehicle:/.test(document.querySelector("#cfgLabel").textContent));
  await page.selectOption("#profileSel", "example");
  step("page loaded, example profile selected");

  // "How these are calculated" uses the live profile and RPM
  await page.click("#howCard summary");
  const how = await page.textContent("#howBody");
  if (!/700 ÷ 60 = 11\.67 Hz/.test(how) || !/fire 3 times per turn/.test(how)) fail("explainer content: " + how.slice(0, 200));
  else step("explainer shows worked numbers");
  const labels = await page.$$eval("#predTable td:nth-child(2)", (t) => t.map((x) => x.textContent));
  if (!labels.includes("firing (3 per rev)") || labels.some((l) => /^firing [0-9]x$/.test(l))) fail("firing labels: " + labels.slice(0, 5));
  else step("firing labels are self-explaining");

  // "Where to probe": diagram renders and dots show instructions
  const nDots = await page.$$eval("#probeDots g.dot", (d) => d.length);
  await page.click("#probeDots g.dot:nth-child(4)");
  const info = await page.textContent("#probeInfo");
  if (nDots !== 7 || !/Idler pulley/.test(info)) fail(`probe guide: ${nDots} dots, info "${info.slice(0, 40)}"`);
  else step("probe guide: 7 dots, tap shows instructions");

  await page.click("#advStart");
  await page.waitForSelector("#advBody:not(.hidden)", { timeout: 240000 })
    .catch(async () => fail("engine did not start: " + (await page.textContent("#advStatus"))));
  if (process.exitCode) { console.error(errors); await browser.close(); return; }
  step("Python engine: " + (await page.textContent("#advStatus")));

  const files = fs.readdirSync(wavDir).filter((f) => f.endsWith(".wav")).sort().map((f) => path.join(wavDir, f));
  await page.setInputFiles("#advFiles", files);
  await page.waitForFunction((n) => document.querySelectorAll("#advClips [data-del]").length === n, files.length, { timeout: 240000 });
  step(`${files.length} clips analyzed`);

  // Spectrum
  await page.selectOption("#specClip", { label: "alternator_1550rpm_2026-12-07.wav" });
  await page.waitForSelector("#plotSpec .main-svg");
  const fnd = await page.$$eval("#specFindings li", (l) => l.map((x) => x.textContent));
  if (!fnd.some((t) => t.includes("BEARING SUSPECT"))) fail("spectrum findings missing bearing suspect: " + fnd);
  else step("spectrum + findings");
  if (shots) await page.screenshot({ path: path.join(shots, "adv-spectrum.png"), fullPage: false });

  // Baseline
  await page.click('#adv .tabs button[data-pane="base"]');
  await page.selectOption("#baseOld", { label: "alternator_1500rpm_2026-11-01.wav" });
  await page.selectOption("#baseNew", { label: "alternator_1550rpm_2026-12-07.wav" });
  await page.click("#baseRun");
  await page.waitForFunction(() => /grew|Nothing grew|failed/.test(document.querySelector("#baseHeadline").textContent));
  const head = await page.textContent("#baseHeadline");
  const cav = await page.textContent("#baseCaveat");
  const rows = await page.$$eval("#baseTable tr", (r) => r.map((x) => x.textContent));
  if (!/peak\(s\) grew/.test(head)) fail("baseline headline: " + head);
  else if (!rows.some((t) => t.includes("drive_end BPFO"))) fail("baseline table lacks BPFO: " + rows);
  else if (!cav.includes("not a measurement standard")) fail("caveat missing");
  else step("baseline: " + head);
  if (shots) await page.screenshot({ path: path.join(shots, "adv-baseline.png"), fullPage: true });

  // Waterfall: untick the baseline clip (healthy) so only defect clips at 3 RPMs remain
  await page.click('#adv .tabs button[data-pane="wf"]');
  await page.selectOption("#comp", "alternator");
  await page.click("#wfRun");
  await page.waitForSelector("#plotWf .main-svg", { timeout: 60000 });
  const wf = await page.$$eval("#wfTable tr", (r) => r.map((x) => x.textContent));
  if (!wf.some((t) => /moves with RPM/.test(t) && /BPFO/.test(t))) fail("waterfall did not find BPFO moving with RPM: " + wf);
  else step("waterfall: BPFO moves with RPM");
  if (shots) await page.screenshot({ path: path.join(shots, "adv-waterfall.png"), fullPage: false });

  // History
  await page.click('#adv .tabs button[data-pane="hist"]');
  await page.selectOption("#histComp", "alternator");
  await page.waitForSelector("#plotHist .main-svg");
  const hrows = await page.$$eval("#histTable tr", (r) => r.length - 1);
  if (hrows < 2) fail("history rows: " + hrows); else step(`history: ${hrows} entries`);
  if (shots) await page.screenshot({ path: path.join(shots, "adv-history.png"), fullPage: false });

  // Session: add a reference clip; the 1550 defect clip pairs with it and reads LOCAL
  await page.setInputFiles("#advFiles", [path.join(wavDir, "session", "reference_1550rpm_2026-12-07.wav")]);
  await page.waitForFunction((n) => document.querySelectorAll("#advClips [data-del]").length === n, files.length + 1, { timeout: 240000 });
  await page.click('#adv .tabs button[data-pane="sess"]');
  await page.waitForFunction(() => /paired/.test(document.querySelector("#sessBody").textContent), null, { timeout: 60000 });
  const sess = await page.textContent("#sessBody");
  await page.click('#adv .tabs button[data-pane="spec"]');
  await page.selectOption("#specClip", { label: "alternator_1550rpm_2026-12-07.wav" });
  const sf = await page.$$eval("#specFindings li", (l) => l.map((x) => x.textContent));
  if (!/BPFO local/.test(sess)) fail("session pane lacks a local BPFO: " + sess.slice(0, 300));
  else if (!sf.some((t) => t.startsWith("Compared with reference clip reference_1550rpm"))) fail("findings not paired: " + sf);
  else if (!sf.some((t) => t.includes("BEARING SUSPECT") && t.includes("[LOCAL"))) fail("bearing not marked LOCAL: " + sf);
  else step("session: reference paired, bearing LOCAL");
  if (shots) {
    await page.click('#adv .tabs button[data-pane="sess"]');
    await page.screenshot({ path: path.join(shots, "adv-session.png"), fullPage: false });
  }

  // Calibrate: runs in Python and fills the table (the demo clips have no shaft tones,
  // so the honest answer for the alternator is "no evidence" or "tentative", never a crash)
  await page.click('#adv .tabs button[data-pane="cal"]');
  await page.click("#calRun");
  await page.waitForFunction(() => /alternator|failed/.test(document.querySelector("#calTable").textContent), null, { timeout: 120000 });
  const calT = await page.textContent("#calTable");
  if (/failed/.test(calT) || !/not recorded/.test(calT)) fail("calibrate table: " + calT.slice(0, 200));
  else step("calibrate: table filled");
  if (shots) await page.screenshot({ path: path.join(shots, "adv-calibrate.png"), fullPage: false });

  const ver = await page.textContent("#version");
  step("footer: " + ver);
  if (errors.length) fail("console errors: " + errors.join(" | "));
  await browser.close();
  console.log(process.exitCode ? "BROWSER CHECK FAILED" : "BROWSER CHECK PASSED");
})();
