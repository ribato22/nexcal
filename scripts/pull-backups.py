#!/usr/bin/env python3
"""Pull immutable backup.sh snapshots onto a Linux recovery host using OpenSSH."""

import argparse
import fcntl
import hashlib
import os
import re
import stat
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path


SNAPSHOT = re.compile(r"nexcal-[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9]{8}")
STAGING = ".partial-pull-"
DUMP = "clinic.dump"
TIME = "backup-started-at.utc"
PAIR = rb"(?:0|[1-9][0-9]{0,18}) [0-9a-f]{64}"
SUMMARIES = {
    "series-history.v1": (85, PAIR + rb"\n"),
    "operations-history.v1": (170, PAIR + b" " + PAIR + rb"\n"),
    "midtrans-history.v1": (85, PAIR + rb"\n"),
}
MANIFEST = "SHA256SUMS"
FILES = (DUMP, TIME, *SUMMARIES, MANIFEST)


def sftp(host, remote, commands, cwd=None):
    result = subprocess.run(
        ["sftp", "-b", "-", "-oLogLevel=ERROR", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
         "-oConnectTimeout=15", "-oServerAliveInterval=15", "-oServerAliveCountMax=3", host],
        input=f'@cd "{remote}"\n' + "\n".join(commands) + "\n",
        stdout=subprocess.PIPE, text=True, errors="replace", cwd=cwd, check=True,
        env={**os.environ, "LC_ALL": "C"},
    )
    return result.stdout


def entries(host, remote):
    # Numeric long listings retain the type and do not split names containing spaces.
    files = {}
    for line in sftp(host, remote, ["@ls -ln"]).splitlines():
        fields = line.split(None, 8)
        if len(fields) == 9:
            kind = fields[0][0]
            name = fields[8].split(" -> ", 1)[0] if kind == "l" else fields[8]
            files[name] = kind
    return files


def read_manifest(directory):
    manifest = directory / MANIFEST
    info = manifest.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size > 512:
        raise ValueError("berkas manifest tidak valid")
    digests = {}
    for line in manifest.read_bytes().splitlines():
        match = re.fullmatch(rb"([a-fA-F0-9]{64}) [ *]([a-z0-9.-]+)", line)
        if not match:
            raise ValueError("format manifest tidak valid")
        filename = match[2].decode("ascii")
        if filename not in FILES or filename == MANIFEST:
            raise ValueError("nama berkas manifest tidak valid")
        if filename in digests:
            raise ValueError("entri manifest ganda")
        digests[filename] = match[1].decode("ascii").lower()
    if DUMP not in digests:
        raise ValueError("checksum arsip tidak ditemukan")
    # Verify small summaries on retries without re-reading the entire archive.
    for name, (max_bytes, pattern) in SUMMARIES.items():
        history = directory / name
        if os.path.lexists(history) != (name in digests):
            raise ValueError(f"{name} dan manifest tidak lengkap")
        if name not in digests:
            continue
        info = history.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > max_bytes:
            raise ValueError(f"berkas {name} tidak valid")
        summary = history.read_bytes()
        if not re.fullmatch(pattern, summary):
            raise ValueError(f"format {name} tidak valid")
        if hashlib.sha256(summary).hexdigest() != digests[name]:
            raise ValueError(f"checksum {name} tidak cocok")
    return digests


def verify(stage, names):
    digests = read_manifest(stage)
    if digests.keys() != names - {MANIFEST} or not (stage / DUMP).stat().st_size:
        raise ValueError("isi cadangan tidak lengkap")
    if TIME in names:
        stamp = stage / TIME
        if stamp.stat().st_size != 21 or not re.fullmatch(
            rb"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z\n", stamp.read_bytes()
        ):
            raise ValueError("format waktu pencadangan tidak valid")
        started = datetime.strptime(stamp.read_text("ascii").strip(), "%Y-%m-%dT%H:%M:%SZ")
        if started.replace(tzinfo=timezone.utc) > datetime.now(timezone.utc):
            raise ValueError("waktu cadangan berada di masa depan")
    for filename, expected in digests.items():
        if filename in SUMMARIES:
            continue  # Already validated by read_manifest.
        digest = hashlib.sha256()
        with (stage / filename).open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError(f"checksum {filename} tidak cocok")


def copy_snapshot(host, remote, root, name):
    snapshot_dir = remote.rstrip("/") + "/" + name
    source = entries(host, snapshot_dir)
    names = {DUMP, MANIFEST} | ({TIME, *SUMMARIES} & source.keys())
    if any(source.get(filename) != "-" for filename in names):
        raise ValueError("berkas cadangan tidak lengkap atau bukan berkas biasa")
    with tempfile.TemporaryDirectory(prefix=STAGING, dir=root) as stage_name:
        stage = Path(stage_name)
        sftp(host, snapshot_dir, [f'@get "{f}" "{f}"' for f in sorted(names)], cwd=stage)
        verify(stage, names)
        stage.rename(root / name)
    print(f"Cadangan tersalin: {name}", flush=True)


def pull(host, remote, root):
    os.umask(0o077)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Penyalinan lain sedang berjalan.")
            return 0
        # A killed client can leave its private staging directory behind.
        for stale in root.glob(STAGING + "????????"):
            if stale.is_symlink() or not stale.is_dir() or any(
                child.name not in FILES for child in stale.iterdir()
            ):
                continue
            for filename in FILES:
                (stale / filename).unlink(missing_ok=True)
            stale.rmdir()

        snapshots = sorted(name for name, kind in entries(host, remote).items()
                           if kind == "d" and SNAPSHOT.fullmatch(name))
        if not snapshots:
            raise ValueError("Belum ada cadangan selesai di server klinik.")
        failed = False
        for name in snapshots:
            try:
                final = root / name
                if os.path.lexists(final):
                    if not stat.S_ISDIR(final.lstat().st_mode):
                        raise ValueError("nama tujuan sudah digunakan")
                    for filename in read_manifest(final):
                        info = (final / filename).lstat()
                        if not stat.S_ISREG(info.st_mode) or not info.st_size:
                            raise ValueError("salinan di tujuan tidak lengkap")
                    continue
                copy_snapshot(host, remote, root, name)
            except (OSError, ValueError, subprocess.CalledProcessError) as error:
                print(f"Gagal menyalin {name}: {error}", file=sys.stderr)
                failed = True
        return int(failed)
    finally:
        os.close(directory)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", metavar="ALIAS-SSH")
    parser.add_argument("remote", metavar="DIREKTORI-SUMBER")
    parser.add_argument("root", type=Path, metavar="DIREKTORI-TUJUAN")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", args.host):
        parser.error("Gunakan nama host atau alias dari konfigurasi SSH.")
    if not re.fullmatch(r"/[\w ./\-]*", args.remote):
        parser.error("Gunakan jalur SFTP absolut berisi huruf, angka, spasi atau tanda /._-.")
    try:
        return pull(args.host, args.remote, args.root)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Penyalinan gagal: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
