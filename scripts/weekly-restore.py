#!/usr/bin/env python3
"""Run a recovery-host restore drill and report the last result to Monit."""

import argparse
import fcntl
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path


SNAPSHOT = re.compile(r"nexcal-[0-9]{8}T[0-9]{6}Z-[a-zA-Z0-9]{8}")
STAMP = "%Y-%m-%dT%H:%M:%SZ"
RESTORE = Path(__file__).resolve().with_name("restore-drill.sh")
MAX_AGE = timedelta(days=8)


def now():
    return datetime.now(timezone.utc).strftime(STAMP)


def utc_time(value):
    if not isinstance(value, str):
        raise ValueError("waktu dalam catatan uji pulih tidak valid")
    return datetime.strptime(value, STAMP).replace(tzinfo=timezone.utc)


def read_state(directory):
    try:
        state = json.loads((directory / "status.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"active": None, "last": None, "last_success_at": None}
    if not isinstance(state, dict) or not {"active", "last", "last_success_at"} <= state.keys():
        raise ValueError("format catatan uji pulih tidak valid")
    for record in (state["active"], state["last"]):
        if record is None:
            continue
        if not isinstance(record, dict) or "snapshot" not in record:
            raise ValueError("catatan percobaan uji pulih tidak valid")
        snapshot = record["snapshot"]
        if snapshot is not None and (not isinstance(snapshot, str) or not SNAPSHOT.fullmatch(snapshot)):
            raise ValueError("nama cadangan dalam catatan uji pulih tidak valid")
        utc_time(record.get("started_at"))
    last = state["last"]
    if state["last_success_at"] is not None:
        utc_time(state["last_success_at"])
    if last is not None and last.get("status") != "interrupted":
        if last.get("status") not in ("success", "failed") or type(last.get("duration_seconds")) is not int:
            raise ValueError("hasil uji pulih tidak valid")
        utc_time(last.get("finished_at"))
        if last["status"] == "success" and (not last["snapshot"] or last["finished_at"] != state["last_success_at"]):
            raise ValueError("catatan keberhasilan uji pulih tidak valid")
    return state


def write_state(directory, lock, state):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory,
                                     prefix=".status-", delete=False) as tmp:
        try:
            json.dump(state, tmp, indent=2)
            tmp.write("\n")
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(tmp.name, directory / "status.json")
            os.fsync(lock)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def latest_backup(root):
    with os.scandir(root) as listing:
        name = max((entry.name for entry in listing if SNAPSHOT.fullmatch(entry.name)
                    and entry.is_dir(follow_symlinks=False)), default=None)
    if name is None:
        raise ValueError("Belum ada cadangan selesai di server pemulihan.")
    return root / name


def run(root, directory, lock, options):
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise ValueError("Uji pulih lain sedang berjalan.") from None
    try:
        state = read_state(directory)
    except ValueError as error:
        print(f"Catatan sebelumnya tidak terbaca: {error}", file=sys.stderr)
        state = {"active": None, "last": None, "last_success_at": None}
    if state["active"]:
        # The previous writer lost its lock before recording a completed result.
        state["last"] = {**state["active"], "status": "interrupted"}
    attempt = {"snapshot": None, "started_at": now()}
    state["active"] = attempt
    start = time.monotonic()
    write_state(directory, lock, state)
    try:
        backup = latest_backup(root)
        attempt["snapshot"] = backup.name
        write_state(directory, lock, state)
        for filename in ("clinic.dump", "SHA256SUMS", "backup-started-at.utc", "series-history.v1"):
            path = backup / filename
            if filename in ("backup-started-at.utc", "series-history.v1") and not os.path.lexists(path):
                continue  # Legacy snapshots may predate either file. The drill checks the manifest.
            if not stat.S_ISREG(path.lstat().st_mode):
                raise ValueError(f"{filename} bukan berkas biasa")
        print(f"Menguji pemulihan {backup.name}.", flush=True)
        subprocess.run(["/bin/sh", RESTORE, backup.absolute(), *options], check=True)
        result = "success"
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Uji pulih gagal: {error}", file=sys.stderr)
        result = "failed"

    finished = now()
    state["last"] = {**attempt, "status": result, "finished_at": finished,
                     "duration_seconds": int(time.monotonic() - start)}
    state["active"] = None
    if result == "success":
        state["last_success_at"] = finished
    write_state(directory, lock, state)
    return int(result != "success")


def check(directory, lock):
    state = read_state(directory)
    if state["active"]:
        try:
            fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            pass  # The restore owns the lock. Report the last completed result.
        else:
            try:
                # The writer might have finished after we read its active record.
                state = read_state(directory)
            finally:
                fcntl.flock(lock, fcntl.LOCK_UN)
            if state["active"]:
                raise ValueError("Uji pulih terputus sebelum hasil tersimpan.")
    last = state["last"]
    if last is None:
        raise ValueError("Belum ada hasil uji pulih mingguan.")
    snapshot = last["snapshot"] or "cadangan belum ditemukan"
    if last["status"] == "interrupted":
        raise ValueError(f"Uji pulih terputus pada {last['started_at']} ({snapshot}).")
    if last["status"] == "failed":
        raise ValueError(f"Uji pulih gagal pada {last['finished_at']} ({snapshot}).")
    finished = utc_time(last["finished_at"])
    age = datetime.now(timezone.utc).replace(microsecond=0) - finished
    if age < timedelta(0):
        raise ValueError("Waktu hasil uji pulih berada di masa depan.")
    if age > MAX_AGE:
        raise ValueError(f"Uji pulih terakhir lebih dari 8 hari lalu ({last['finished_at']}).")
    print(f"Uji pulih berhasil: {snapshot}, selesai {last['finished_at']}, "
          f"durasi {last['duration_seconds']} detik.")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    runner = commands.add_parser("run")
    runner.add_argument("backup_root", type=Path)
    runner.add_argument("state_dir", type=Path)
    runner.add_argument("options", nargs=argparse.REMAINDER, help="opsi restore-drill.sh")
    commands.add_parser("check").add_argument("state_dir", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.command == "run":
            args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        elif not args.state_dir.exists():
            raise ValueError("Belum ada hasil uji pulih mingguan.")
        lock = os.open(args.state_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if args.command == "check":
                return check(args.state_dir, lock)
            return run(args.backup_root, args.state_dir, lock, args.options)
        finally:
            os.close(lock)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
