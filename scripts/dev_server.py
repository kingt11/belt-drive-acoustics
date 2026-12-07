"""Local development server for the phone page: serves the built site and answers the
page's Python calls with real CPython (belt_acoustics.webapi), so the Advanced mode can
be tested without downloading Pyodide.

    scripts/build_site.sh && python scripts/dev_server.py      # then open
    http://127.0.0.1:8766/index.html?pybridge=local

Listens on 127.0.0.1 only. Not part of the published site.
"""

from __future__ import annotations

import json
import sys
import tempfile
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from belt_acoustics import webapi  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="belt-dev-"))
ALLOWED = {"analyze_clip", "compare", "waterfall", "summary", "forget"}


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *a):  # quiet
        pass

    def do_POST(self):
        u = urlparse(self.path)
        if not u.path.startswith("/__py/"):
            return self.send_error(404)
        fn = u.path[len("/__py/"):]
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        try:
            if fn == "ping":
                out = {"ok": True}
            elif fn == "__write":
                name = Path(parse_qs(u.query)["path"][0]).name    # flatten into TMP
                (TMP / name).write_bytes(body)
                out = {"ok": True}
            elif fn in ALLOWED:
                kw = json.loads(body or b"{}")
                if "path" in kw:
                    kw["path"] = str(TMP / Path(kw["path"]).name)
                out = getattr(webapi, fn)(**kw)
            else:
                return self.send_error(404)
        except Exception as e:  # report to the page
            msg = f"{type(e).__name__}: {e}".encode()
            self.send_response(500)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)
            return
        data = json.dumps(out).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main():
    site = ROOT / "_site"
    if not site.exists():
        sys.exit("run scripts/build_site.sh first")
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    srv = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(site)))
    print(f"http://127.0.0.1:{port}/index.html?pybridge=local")
    srv.serve_forever()


if __name__ == "__main__":
    main()
