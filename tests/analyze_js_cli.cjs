// node tests/analyze_js_cli.cjs config.json file.wav [...]  -> JSON findings per file
// Used by tests/test_web_parity.py to check web/analyze.js on synthetic recordings.
const fs = require("fs");
const path = require("path");
global.BeltPhysics = require(path.join(__dirname, "..", "web", "physics.js"));
const A = require(path.join(__dirname, "..", "web", "analyze.js"));

const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const out = {};
for (const file of process.argv.slice(3)) {
  const b = fs.readFileSync(file);
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  const { x, fs: rate } = A.parseWav(ab);
  A.normalize(x);
  const meta = A.parseName(path.basename(file));
  const r = A.analyze(x, rate, cfg, meta.rpm, meta.component);
  out[path.basename(file)] = { rpm: r.rpm, findings: r.findings.map((f) => f.text) };
}
console.log(JSON.stringify(out));
