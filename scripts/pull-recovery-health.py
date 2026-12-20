#!/usr/bin/env python3
"""Fetch a small, read-only recovery report into the clinic's dedicated mount."""

import argparse
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path


def timestamp(value):
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    return datetime.strptime(value, fmt).strftime(fmt) == value


def summary(raw):
    # Only allow the producer's exact, non-identifying fields into the shared directory.
    data = json.loads(raw.decode("utf-8"))
    copy, weekly = data["copy"], data["weekly"]
    if (set(data) != {"checkedAt", "copy", "weekly"} or not timestamp(data["checkedAt"])
            or set(copy) != {"state", "startedAt"} or copy["state"] not in ("ok", "stale", "failed")
            or set(weekly) - {"midtransVerified"} != {"state", "at", "lastSuccessAt", "operationsVerified"}
            or weekly["state"] not in ("success", "failed", "running", "interrupted", "unknown", "invalid")
            or type(weekly["operationsVerified"]) is not bool
            or type(weekly.get("midtransVerified", False)) is not bool):
        raise ValueError()
    for date in [copy["startedAt"], weekly["at"], weekly["lastSuccessAt"]]:
        if date is not None and not timestamp(date):
            raise ValueError()
    return data


def timeout(*_):
    raise TimeoutError()


def fetch(host):
    cmd = ["ssh", "-nT", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oConnectTimeout=15",
           "-oClearAllForwardings=yes", "-oForwardAgent=no", host, "nexcal-recovery-health"]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as ssh:
        signal.alarm(300)
        try:
            raw = ssh.stdout.read(1025)
            if len(raw) > 1024 or ssh.wait() != 0:
                raise ValueError()
            return summary(raw)
        finally:
            signal.alarm(0)
            if ssh.poll() is None:
                ssh.kill()


def publish(directory, data):
    with tempfile.NamedTemporaryFile(dir=directory, mode="w", prefix=".recovery-", delete=False) as tmp:
        try:
            json.dump(data, tmp, separators=(",", ":"))
            tmp.write("\n")
            tmp.flush()
            os.fchmod(tmp.fileno(), 0o644)
            os.fsync(tmp.fileno())
            os.replace(tmp.name, directory / "recovery.json")
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", metavar="ALIAS-SSH")
    parser.add_argument("directory", type=Path, metavar="DIREKTORI-LAPORAN")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", args.host):
        parser.error("Gunakan alias SSH server pemulihan.")
    os.umask(0o077)
    signal.signal(signal.SIGALRM, timeout)
    directory = args.directory
    lock = os.open(directory, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for entry in directory.iterdir():
            # An interrupted atomic write may leave a staging file. Never read or publish it.
            staging = re.fullmatch(r"\.recovery-[a-z0-9_]{8}", entry.name)
            if (entry.name != "recovery.json" and not staging) or entry.is_symlink() or not entry.is_file():
                raise ValueError()
        try:
            data = fetch(args.host)
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            # A failed fetch must not leave a previous green report in the app.
            publish(directory, {"unavailable": True})
            print("Laporan tidak masuk. Periksa SSH dan perintah laporan di server pemulihan.", file=sys.stderr)
            return 1
        publish(directory, data)
        return 0
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError):
        print("Gunakan direktori khusus laporan yang dapat ditulis dan tidak sedang digunakan.", file=sys.stderr)
        sys.exit(1)
