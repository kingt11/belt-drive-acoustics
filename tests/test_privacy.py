"""Run the leak guard over every tracked file and the commit log.

Needs private patterns (gitignored .private-patterns file or PRIVATE_PATTERNS env var);
skipped where neither exists (e.g. CI), since the patterns themselves are private.
"""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.skipif(not (ROOT / ".private-patterns").exists() and not os.environ.get("PRIVATE_PATTERNS"),
                    reason="no private patterns available")
@pytest.mark.skipif(shutil.which("git") is None, reason="git not installed")
def test_no_private_text_tracked():
    r = subprocess.run(["bash", str(ROOT / "scripts" / "check_private.sh"), "--all"],
                       cwd=ROOT, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def test_private_files_are_ignored():
    for rel in (".env", ".private-patterns", "web/vehicle.json",
                "recordings/x.wav"):
        r = subprocess.run(["git", "check-ignore", "-q", rel], cwd=ROOT)
        assert r.returncode == 0, f"{rel} is not gitignored"
