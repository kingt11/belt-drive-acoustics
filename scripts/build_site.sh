#!/usr/bin/env bash
# Assemble the published site in _site/: the static page (web/) plus the Python package
# that the page's Advanced mode runs in the browser (Pyodide), and a version stamp.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/_site"
rm -rf "$out"
cp -r "$root/web" "$out"
rm -f "$out/vehicle.json"                     # never publish a personal export
mkdir -p "$out/py/belt_acoustics" "$out/py/config"
cp "$root"/belt_acoustics/*.py "$out/py/belt_acoustics/"
cp "$root/config/bearings.yaml" "$out/py/config/"

sha="${GITHUB_SHA:-$(git -C "$root" rev-parse HEAD 2>/dev/null || echo dev)}"
python3 - "$out" "${sha:0:7}" <<'EOF'
import json, sys, datetime, pathlib
out, sha = pathlib.Path(sys.argv[1]), sys.argv[2]
files = sorted(str(p.relative_to(out / "py")) for p in (out / "py").rglob("*") if p.is_file())
(out / "py" / "manifest.json").write_text(json.dumps({"files": files}, indent=1))
ver = {"commit": sha, "built": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")}
(out / "version.json").write_text(json.dumps(ver))
print(f"built {out} ({len(files)} python files, commit {sha})")
EOF
