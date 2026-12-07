// Bridge to the Python analysis (belt_acoustics/webapi.py).
//
// Normal use: loads Pyodide (CPython compiled to WebAssembly) from the CDN and runs the
// package files that the build copies into py/. Everything runs on the device; nothing
// is uploaded.
//
// Development: open the page with ?pybridge=local while scripts/dev_server.py is serving
// it, and calls go to real CPython on that local server instead (same webapi.py).
(function (root) {
  "use strict";
  const PYODIDE_VERSION = "314.0.8";
  const PYODIDE_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
  const PACKAGES = ["numpy", "scipy", "pyyaml"];
  const HOME = "/home/pyodide";

  const local = new URLSearchParams(root.location ? root.location.search : "").get("pybridge") === "local";
  let pyodide = null, ready = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error("could not load " + src));
      document.head.appendChild(s);
    });
  }

  async function initPyodide(status) {
    status("downloading Python (first time only, ~30 MB)…");
    await loadScript(PYODIDE_URL + "pyodide.js");
    pyodide = await root.loadPyodide({ indexURL: PYODIDE_URL });
    status("loading numpy / scipy…");
    await pyodide.loadPackage(PACKAGES);
    status("loading analysis code…");
    const manifest = await (await fetch("py/manifest.json")).json();
    for (const rel of manifest.files) {
      const text = await (await fetch("py/" + rel)).text();
      const path = `${HOME}/${rel}`;
      pyodide.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
      pyodide.FS.writeFile(path, text);
    }
    pyodide.runPython(`import sys\nsys.path.insert(0, "${HOME}")\nfrom belt_acoustics import webapi`);
    status(`ready (Python ${pyodide.runPython("import sys; sys.version.split()[0]")})`);
  }

  async function initLocal(status) {
    const r = await fetch("/__py/ping", { method: "POST" });
    if (!r.ok) throw new Error("local Python bridge not available");
    status("ready (local CPython bridge)");
  }

  const api = {
    isLocal: local,
    init(status = () => {}) {
      if (!ready) ready = (local ? initLocal(status) : initPyodide(status)).catch((e) => { ready = null; throw e; });
      return ready;
    },
    async writeFile(path, bytes) {
      await api.init();
      if (local) {
        const r = await fetch("/__py/__write?path=" + encodeURIComponent(path), { method: "POST", body: bytes });
        if (!r.ok) throw new Error(await r.text());
        return;
      }
      pyodide.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
      pyodide.FS.writeFile(path, bytes);
    },
    async call(fn, kwargs = {}) {
      await api.init();
      if (local) {
        const r = await fetch("/__py/" + fn, { method: "POST", body: JSON.stringify(kwargs) });
        if (!r.ok) throw new Error(await r.text());
        return r.json();
      }
      pyodide.globals.set("_fn", fn);
      pyodide.globals.set("_kw", JSON.stringify(kwargs));
      const out = pyodide.runPython("import json\njson.dumps(getattr(webapi, _fn)(**json.loads(_kw)))");
      return JSON.parse(out);
    },
  };
  root.BeltPy = api;
})(typeof self !== "undefined" ? self : this);
