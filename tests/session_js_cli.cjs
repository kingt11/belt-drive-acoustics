// node tests/session_js_cli.cjs config.json a.wav b.wav ...  -> JSON session result
// Used by tests/test_reference.py to check web/analyze.js against analyze.py.
const fs = require("fs");
const path = require("path");
global.BeltPhysics = require(path.join(__dirname, "..", "web", "physics.js"));
const A = require(path.join(__dirname, "..", "web", "analyze.js"));

const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const items = process.argv.slice(3).map((file) => {
  const b = fs.readFileSync(file);
  const { x, fs: rate } = A.parseWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  A.normalize(x);
  return { name: path.basename(file), x, fs: rate };
});
const { clips, summary } = A.analyzeSession(items, cfg);
console.log(JSON.stringify({
  clips: clips.map((c) => ({ name: c.name, flags: c.res.flags, findings: c.res.findings.map((f) => f.text),
                             reference: c.res.reference })),
  summary,
}));
