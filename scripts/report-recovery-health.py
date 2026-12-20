#!/usr/bin/env python3
"""Emit only the verified copy and drill outcomes for the clinic owner."""

import argparse
import json
import os
import runpy
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
STAMP = "%Y-%m-%dT%H:%M:%SZ"


def timestamp(value):
    instant = datetime.strptime(value, STAMP).replace(tzinfo=timezone.utc)
    if instant.strftime(STAMP) != value or instant > datetime.now(timezone.utc):
        raise ValueError("invalid time")
    return value


def copy_report(root):
    # The local reporter writes a summary even when a checksum or age check fails.
    failed = {"state": "failed", "startedAt": None}
    try:
        with tempfile.TemporaryDirectory() as folder:
            subprocess.run(["/bin/sh", SCRIPTS / "report-backup-health.sh", root, folder],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            data = json.loads((Path(folder) / "backup.json").read_text(encoding="utf-8"))
        if data["state"] in ("ok", "stale"):
            return {"state": data["state"], "startedAt": timestamp(data["startedAt"])}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return failed


def weekly_report(directory):
    empty = {"state": "unknown", "at": None, "lastSuccessAt": None,
             "operationsVerified": False, "midtransVerified": False}
    try:
        try:
            lock = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        except FileNotFoundError:
            return empty
        try:
            # Share the nonblocking lock and validation used by the weekly Monit check.
            weekly = runpy.run_path(str(SCRIPTS / "weekly-restore.py"))
            state, activity = weekly["progress"](lock)
        finally:
            os.close(lock)
        record = state["active"] or state["last"]
        if record is None:
            return empty if state["last_success_at"] is None else {**empty, "state": "invalid"}
        outcome = activity or record["status"]
        at = timestamp(record["started_at"] if outcome in ("running", "interrupted") else record["finished_at"])
        success = state["last_success_at"]
        if success is not None and timestamp(success) > at:
            raise ValueError("invalid order")
        return {"state": outcome, "at": at, "lastSuccessAt": success,
                "operationsVerified": outcome == "success" and record.get("operations_verified", False),
                "midtransVerified": outcome == "success" and record.get("midtrans_verified", False)}
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return {**empty, "state": "invalid"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backup_root", type=Path)
    parser.add_argument("state_dir", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    copy = copy_report(args.backup_root)
    weekly = weekly_report(args.state_dir)
    checked = datetime.now(timezone.utc).strftime(STAMP)
    print(json.dumps({"checkedAt": checked, "copy": copy, "weekly": weekly}, separators=(",", ":")))


if __name__ == "__main__":
    main()
