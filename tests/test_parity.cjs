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
    for (const k of ["component", "kind", "label", "approx", "placeholder"]) {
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
