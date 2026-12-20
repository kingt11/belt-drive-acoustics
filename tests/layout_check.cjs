// Checks the "Where to probe" belt drawing (web/guide.js) for every profile with a layout:
// each straight run must be tangent to both pulleys it joins, on the side given by "wrap".
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const src = fs.readFileSync(path.join(root, "web", "guide.js"), "utf8");
const body = src.slice(src.indexOf("  function tangent"), src.indexOf("  function renderProbe"));
const { beltPath } = new Function(body + "\nreturn { tangent, beltPath };")();
let checked = 0;
for (const f of fs.readdirSync(path.join(root, "web", "profiles"))) {
  const L = JSON.parse(fs.readFileSync(path.join(root, "web", "profiles", f))).layout;
  if (!L) continue;
  const parts = L.belt.map((k) => Object.assign({ key: k }, L.parts[k]));
  beltPath(parts).segs.forEach(([a, b], i) => {
    const P = parts[i], Q = parts[(i + 1) % parts.length];
    const ux = b.x - a.x, uy = b.y - a.y, l = Math.hypot(ux, uy);
    for (const [c, t] of [[P, a], [Q, b]]) {
      const cross = (ux * (c.y - t.y) - uy * (c.x - t.x)) / l;
      const want = c.wrap === "ccw" ? -c.r : c.r;
      if (Math.abs(cross - want) > 1e-6) {
        console.error(`${f}: ${P.key} -> ${Q.key} is not tangent to ${c.key} on its ${c.wrap} side`);
        process.exit(1);
      }
    }
    checked++;
  });
}
console.log(`ok: ${checked} belt runs`);
