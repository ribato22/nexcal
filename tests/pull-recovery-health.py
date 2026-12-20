"""Exercise the clinic receiver with a controlled SSH stdout and exit code."""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

script = Path(__file__).resolve().parents[1] / "scripts" / "pull-recovery-health.py"
stamp = "2026-12-03T12:00:00Z"
valid = {"checkedAt": stamp, "copy": {"state": "ok", "startedAt": stamp},
         "weekly": {"state": "success", "at": stamp, "lastSuccessAt": stamp, "operationsVerified": True}}

with tempfile.TemporaryDirectory() as base:
    root = Path(base)
    store = root / "summary"
    store.mkdir()
    file = store / "recovery.json"
    ssh = root / "ssh"
    ssh.write_text("""#!/bin/sh
case "$*" in
  *BatchMode=yes*StrictHostKeyChecking=yes*test-recovery*nexcal-recovery-health*) ;;
  *) exit 2 ;;
esac
cat "$FIXTURE"
exit "$RESULT"
""")
    ssh.chmod(0o700)
    env = {**os.environ, "PATH": base + os.pathsep + os.environ["PATH"], "FIXTURE": str(root / "private"), "RESULT": "0"}

    def attempt(data, success, code=0, leftovers=()):
        fixture = root / "private"
        fixture.write_text(data if isinstance(data, str) else json.dumps(data))
        run = subprocess.run([sys.executable, script, "test-recovery", store], capture_output=True,
                             text=True, timeout=10, env={**env, "RESULT": str(code)})
        assert (run.returncode == 0) == success, run.stderr
        assert "PRIVATE" not in run.stdout + run.stderr
        assert json.loads(file.read_text()) == (data if success else {"unavailable": True})
        assert set(store.iterdir()) == {file, *leftovers}

    attempt(valid, True)
    for coverage in [True, False]:
        attempt({**valid, "weekly": {**valid["weekly"], "midtransVerified": coverage}}, True)
    attempt(valid, False, 255)
    for bad in ["{", " " * 2048, {**valid, "path": "PRIVATE"},
                {**valid, "weekly": {**valid["weekly"], "at": "PRIVATE"}},
                {**valid, "weekly": {**valid["weekly"], "midtransVerified": 1}},
                {**valid, "weekly": {**valid["weekly"], "midtransVerified": True, "note": "PRIVATE"}},
                {**valid, "copy": {**valid["copy"], "state": "PRIVATE"}}]:
        attempt(bad, False)
    attempt({**valid, "copy": {"state": "failed", "startedAt": None},
             "weekly": {"state": "failed", "at": stamp, "lastSuccessAt": None, "operationsVerified": False}}, True)
    attempt(valid, True)
    # A power loss before the atomic rename leaves the last report and an unfinished file.
    with tempfile.NamedTemporaryFile(dir=store, prefix=".recovery-", delete=False) as tmp:
        tmp.write(b"{")
        interrupted = Path(tmp.name)
    attempt(valid, False, 255, (interrupted,))
    attempt(valid, True, leftovers=(interrupted,))
    assert interrupted.read_bytes() == b"{"
    interrupted.unlink()
    interrupted.symlink_to(root / "private")
    refused = subprocess.run([sys.executable, script, "test-recovery", store], timeout=5, capture_output=True, env=env)
    assert refused.returncode and interrupted.is_symlink()
    interrupted.unlink()
    file.unlink()
    file.symlink_to(root / "private")
    result = subprocess.run([sys.executable, script, "test-recovery", store], timeout=5, capture_output=True, env=env)
    assert result.returncode and file.is_symlink()
    assert json.loads((root / "private").read_text()) == valid
    print("PASS clinic receiver, SSH failure, malformed, privacy, failed drill, interrupted write, recovery and symlink refusal")
