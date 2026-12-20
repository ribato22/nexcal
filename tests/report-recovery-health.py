"""Run the recovery report against real checksums and the weekly state writer on Linux."""

import fcntl
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
STAMP = "%Y-%m-%dT%H:%M:%SZ"


def ago(hours):
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).strftime(STAMP)


class RecoveryReport(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.copies = self.root / "private copies"
        self.state = self.root / "private weekly"
        self.status = self.state / "status.json"

    def snapshot(self, hours):
        stamp = ago(hours)
        name = "nexcal-" + stamp.replace("-", "").replace(":", "") + "-private0"
        self.latest = self.copies / name
        self.latest.mkdir(parents=True)
        digest = hashlib.sha256(b"").hexdigest()
        files = {"clinic.dump": "private patient", "backup-started-at.utc": stamp + "\n",
                 "operations-history.v1": f"0 {digest} 0 {digest}\n"}
        with (self.latest / "SHA256SUMS").open("w") as manifest:
            for key, value in files.items():
                (self.latest / key).write_text(value)
                manifest.write(f"{hashlib.sha256(value.encode()).hexdigest()}  {key}\n")
        return stamp

    def report(self):
        start = ago(0)
        result = subprocess.run([sys.executable, SCRIPTS / "report-recovery-health.py", self.copies, self.state],
                                check=True, timeout=10, capture_output=True, text=True)
        self.assertEqual(result.stderr, "")
        self.assertEqual(len(result.stdout.splitlines()), 1)
        self.assertNotRegex(result.stdout, r"private|nexcal-|[0-9a-f]{64}")
        data = json.loads(result.stdout)
        self.assertEqual(set(data), {"checkedAt", "copy", "weekly"})
        self.assertTrue(start <= data["checkedAt"] <= ago(0))
        self.assertEqual(set(data["copy"]), {"state", "startedAt"})
        self.assertEqual(set(data["weekly"]), {"state", "at", "lastSuccessAt", "operationsVerified", "midtransVerified"})
        return data

    def test_copy_checks_are_independent_of_the_weekly_drill(self):
        data = self.report()
        self.assertEqual(data["copy"], {"state": "failed", "startedAt": None})
        self.assertEqual(data["weekly"], {"state": "unknown", "at": None,
                                          "lastSuccessAt": None, "operationsVerified": False, "midtransVerified": False})
        old = self.snapshot(27)
        self.assertEqual(self.report()["copy"], {"state": "stale", "startedAt": old})
        self.snapshot(2)
        (self.latest / "clinic.dump").write_text("corrupt")
        self.assertEqual(self.report()["copy"], {"state": "failed", "startedAt": None})
        fresh = self.snapshot(1)
        self.assertEqual(self.report()["copy"], {"state": "ok", "startedAt": fresh})

    def test_weekly_writer_preserves_success_but_never_hides_a_later_failure(self):
        self.snapshot(1)
        # Isolate the writer from Docker. PostgreSQL is exercised by backup-restore.integration.test.ts.
        runner = self.root / "weekly-restore.py"
        shutil.copyfile(SCRIPTS / runner.name, runner)
        drill = self.root / "restore-drill.sh"
        drill.write_text('test -f "$1/operations-history.v1"\n')
        run = [sys.executable, runner, "run", self.copies, self.state]
        subprocess.run(run, check=True, capture_output=True)
        self.assertFalse(self.report()["weekly"]["operationsVerified"])
        strict = [*run, "--require-operations-history"]
        subprocess.run(strict, check=True, capture_output=True)
        last = json.loads(self.status.read_text())["last_success_at"]
        self.assertEqual(self.report()["weekly"], {"state": "success", "at": last,
                                                  "lastSuccessAt": last, "operationsVerified": True, "midtransVerified": False})
        drill.write_text("exit 1\n")
        self.assertEqual(subprocess.run(strict, capture_output=True).returncode, 1)
        failed = json.loads(self.status.read_text())["last"]["finished_at"]
        self.assertEqual(self.report()["weekly"], {"state": "failed", "at": failed,
                                                  "lastSuccessAt": last, "operationsVerified": False, "midtransVerified": False})
        drill.write_text("exit 0\n")
        subprocess.run(strict, check=True, capture_output=True)
        self.assertTrue(self.report()["weekly"]["operationsVerified"])

    def test_weekly_writer_requires_the_midtrans_proof_when_present(self):
        self.snapshot(1)
        proof = self.latest / "midtrans-history.v1"
        runner = self.root / "weekly-restore.py"
        shutil.copyfile(SCRIPTS / runner.name, runner)
        drill = self.root / "restore-drill.sh"
        # Require exactly one flag. The real comparison is exercised by the PostgreSQL drill.
        drill.write_text('test "$#" = 2 && test "$2" = "--require-midtrans-history" && test -f "$1/midtrans-history.v1"\n')
        run = [sys.executable, runner, "run", self.copies, self.state]
        strict = [*run, "--require-midtrans-history"]
        self.assertEqual(subprocess.run(strict, capture_output=True).returncode, 1)
        proof.symlink_to("clinic.dump")
        self.assertEqual(subprocess.run(strict, capture_output=True).returncode, 1)
        proof.unlink()
        proof.write_text("private")
        for command in (run, strict):
            subprocess.run(command, check=True, capture_output=True)
            weekly = self.report()["weekly"]
            self.assertTrue(weekly["midtransVerified"])
            self.assertFalse(weekly["operationsVerified"])
        drill.write_text("exit 1\n")
        self.assertEqual(subprocess.run(run, capture_output=True).returncode, 1)
        self.assertFalse(self.report()["weekly"]["midtransVerified"])
        self.assertNotIn("private patient", self.status.read_text())

    def test_legacy_proof_running_and_interrupted(self):
        self.state.mkdir()
        last, start = ago(220), ago(1)
        previous = {"snapshot": "nexcal-20260101T010000Z-private0", "status": "success",
                    "started_at": last, "finished_at": last, "duration_seconds": 0, "extra": "private"}
        state = {"last": previous, "last_success_at": last, "active": None}
        self.status.write_text(json.dumps(state))
        self.assertEqual(self.report()["weekly"], {"state": "success", "at": last,
                                                  "lastSuccessAt": last, "operationsVerified": False, "midtransVerified": False})
        check = [sys.executable, SCRIPTS / "weekly-restore.py", "check", self.state]
        stale = subprocess.run(check, capture_output=True, text=True)
        self.assertEqual(stale.returncode, 1)
        self.assertIn("lebih dari 8 hari", stale.stderr)
        last = ago(2)
        previous["started_at"] = previous["finished_at"] = state["last_success_at"] = last
        state["active"] = {"snapshot": None, "started_at": start}
        self.status.write_text(json.dumps(state))
        lock = os.open(self.state, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.report()["weekly"], {"state": "running", "at": start,
                                                      "lastSuccessAt": last, "operationsVerified": False, "midtransVerified": False})
            # The Monit check continues to report the previous completed result.
            subprocess.run(check, check=True, timeout=5, capture_output=True)
        finally:
            os.close(lock)
        self.assertEqual(self.report()["weekly"], {"state": "interrupted", "at": start,
                                                  "lastSuccessAt": last, "operationsVerified": False, "midtransVerified": False})
        interrupted = subprocess.run(check, capture_output=True, text=True)
        self.assertEqual(interrupted.returncode, 1)
        self.assertIn("terputus", interrupted.stderr)

    def test_unsafe_or_malformed_status_does_not_mask_a_good_copy(self):
        fresh = self.snapshot(1)
        self.state.mkdir()

        def invalid():
            data = self.report()
            self.assertEqual(data["weekly"], {"state": "invalid", "at": None,
                                             "lastSuccessAt": None, "operationsVerified": False, "midtransVerified": False})
            self.assertEqual(data["copy"], {"state": "ok", "startedAt": fresh})

        empty = '{"active":null,"last":null,"last_success_at":null}'
        for contents in ("{", empty + " " * 16384, "[" * 2000 + "]" * 2000):
            self.status.write_text(contents)
            invalid()
        record = {"snapshot": "nexcal-20260101T010000Z-private0", "status": "success",
                  "started_at": fresh, "finished_at": fresh, "duration_seconds": 0}
        for change in ({"operations_verified": "yes"}, {"midtrans_verified": 1}, {"started_at": ago(-2)},
                       {"started_at": ago(0)}, {"duration_seconds": -1}):
            self.status.write_text(json.dumps({"active": None, "last": {**record, **change}, "last_success_at": fresh}))
            invalid()
        future = ago(-1)
        self.status.write_text(json.dumps({"active": None, "last": {**record, "finished_at": future},
                                           "last_success_at": future}))
        invalid()
        self.status.unlink()
        target = self.root / "secret"
        target.write_text(empty)
        self.status.symlink_to(target)
        invalid()
        self.status.unlink()
        os.mkfifo(self.status)
        invalid()


if __name__ == "__main__":
    unittest.main()
