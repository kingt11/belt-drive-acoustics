// node tests/test_parity.cjs  -- web/physics.js must reproduce tests/golden.json exactly.
const fs = require("fs");
const path = require("path");
const phys = require(path.join(__dirname, "..", "web", "physics.js"));

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, "golden.json"), "utf8"));
const TOL = 1e-9;
let fails = 0;

for (const c of golden.cases) {
  const got = phys.predict(golden.config, c.rpm);
  if (got.length !== c.lines.length) {
    console.error(`rpm ${c.rpm}: ${got.length} lines, expected ${c.lines.length}`);
    fails++;
    continue;
  }
  c.lines.forEach((exp, i) => {
    const g = got[i];
    for (const k of ["component", "kind", "label", "harmonic", "approx", "placeholder"]) {
      if (g[k] !== exp[k]) { console.error(`rpm ${c.rpm} #${i} ${k}: ${g[k]} != ${exp[k]}`); fails++; }
    }
    for (const k of ["hz", "lo", "hi"]) {
      const rel = Math.abs(g[k] - exp[k]) / Math.max(Math.abs(exp[k]), 1e-12);
      if (rel > TOL) { console.error(`rpm ${c.rpm} #${i} ${exp.label} ${k}: ${g[k]} vs ${exp[k]}`); fails++; }
    }
  });
}
if (fails) { console.error(`parity FAILED (${fails})`); process.exit(1); }
console.log(`parity OK: ${golden.cases.length} rpm cases`);

// Config resolution parity: physics.resolve(raw, catalog) must equal Python's config.resolve.
const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "web", "bearings.json"), "utf8"));
const canon = (v) => Array.isArray(v) ? v.map(canon)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
let rfails = 0;
for (const rc of golden.resolve_cases || []) {
  const got = JSON.stringify(canon(phys.resolve(rc.raw, catalog)));
  const exp = JSON.stringify(canon(rc.resolved));
  if (got !== exp) { console.error(`resolve ${rc.name} differs:\n got ${got}\n exp ${exp}`); rfails++; }
}
for (const bad of [{}, { engine: { cylinders: 6 }, belt: { length_mm: 1 }, pulleys: { a: { dia_mm: 1 } } }]) {
  let threw = false;
  try { phys.resolve(bad, catalog); } catch (e) { threw = true; }
  if (!threw) { console.error("resolve accepted an invalid config"); rfails++; }
}
if (rfails) { console.error(`resolve parity FAILED (${rfails})`); process.exit(1); }
console.log(`resolve parity OK: ${(golden.resolve_cases || []).length} profiles`);
