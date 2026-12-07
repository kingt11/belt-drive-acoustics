"""Run the leak guard over every tracked file and the commit log.

Needs the local, gitignored .private-patterns file; skipped where it doesn't exist
(e.g. a fresh clone), since the patterns themselves are private.
"""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.skipif(not (ROOT / ".private-patterns").exists(), reason="no local .private-patterns")
@pytest.mark.skipif(shutil.which("git") is None, reason="git not installed")
def test_no_private_text_tracked():
    r = subprocess.run(["bash", str(ROOT / "scripts" / "check_private.sh"), "--all"],
                       cwd=ROOT, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def test_private_files_are_ignored():
    for rel in (".env", ".private-patterns", "config/vehicle.yaml", "web/vehicle.json",
                "recordings/x.wav"):
        r = subprocess.run(["git", "check-ignore", "-q", rel], cwd=ROOT)
        assert r.returncode == 0, f"{rel} is not gitignored"
