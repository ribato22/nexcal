"""Interrupt a real SFTP download, then verify recovery-host publication and retry."""

import hashlib
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
HISTORY = "series-history.v1"
SUMMARY = b"4 " + hashlib.sha256(b"synthetic changes").hexdigest().encode() + b"\n"
OPERATIONS = "operations-history.v1"
PROOF = (b"1 " + hashlib.sha256(b"DP reviews").hexdigest().encode() +
         b" 2 " + hashlib.sha256(b"WhatsApp handoffs").hexdigest().encode() + b"\n")
MIDTRANS = "midtrans-history.v1"
CHECKS = b"3 " + hashlib.sha256(b"Midtrans checks").hexdigest().encode() + b"\n"


def snapshot(source, hours_ago, dump, history=None, operations=None, midtrans=None):
    started = datetime.now(timezone.utc) - timedelta(hours=hours_ago)
    directory = source / f"nexcal-{started:%Y%m%dT%H%M%SZ}-abcdefgh"
    directory.mkdir()
    stamp = f"{started:%Y-%m-%dT%H:%M:%SZ}\n".encode()
    (directory / "clinic.dump").write_bytes(dump)
    (directory / "backup-started-at.utc").write_bytes(stamp)
    if history is not None:
        (directory / HISTORY).write_bytes(history)
    if operations is not None:
        (directory / OPERATIONS).write_bytes(operations)
    if midtrans is not None:
        (directory / MIDTRANS).write_bytes(midtrans)
    manifest = "".join(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"
                       for path in sorted(directory.iterdir()))
    (directory / "SHA256SUMS").write_text(manifest)
    return directory


def keys(path):
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(path)], check=True)


@contextmanager
def sftp_server(work):
    # sshd requires root-owned chroot ancestors. Only synthetic snapshots are inside the jail.
    work.chmod(0o711)
    jail = work / "jail"
    source = jail / "clinic backups"
    source.mkdir(parents=True)
    (source / ".partial-nexcal-in-progress").mkdir()
    keys(work / "host")
    keys(work / "client")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    sshd_config = work / "sshd_config"
    sshd_config.write_text(f"""ListenAddress 127.0.0.1
Port {port}
PidFile {work}/sshd.pid
HostKey {work}/host
AuthorizedKeysFile {work}/client.pub
AllowUsers nobody
UsePAM yes
AuthenticationMethods publickey
DisableForwarding yes
ChrootDirectory {jail}
Subsystem sftp internal-sftp
ForceCommand internal-sftp -R
""")
    known_hosts = work / "known_hosts"
    known_hosts.write_text(f"[127.0.0.1]:{port} " + (work / "host.pub").read_text())
    client_config = work / "ssh_config"
    client_config.write_text(f"""Host test-clinic
  HostName 127.0.0.1
  Port {port}
  User nobody
  IdentityFile {work}/client
  IdentitiesOnly yes
  UserKnownHostsFile {known_hosts}
  GlobalKnownHostsFile /dev/null
""")

    # Use the real clients with a private config; slow only the connection we interrupt.
    transport = work / "transport"
    transport.write_text('#!/bin/sh\necho "$$" > "$TEST_SSH_PID"\nexec /usr/bin/ssh "$@"\n')
    transport.chmod(0o700)
    client = work / "sftp"
    client.write_text(
        '#!/bin/sh\nif [ -n "${TEST_SLOW:-}" ]; then set -- -l 1024 "$@"; fi\n'
        'exec /usr/bin/sftp -F "$TEST_CONFIG" -S "$TEST_TRANSPORT" "$@"\n'
    )
    client.chmod(0o700)
    env = {**os.environ, "PATH": str(work) + os.pathsep + os.environ["PATH"],
           "TEST_CONFIG": str(client_config), "TEST_TRANSPORT": str(transport),
           "TEST_SSH_PID": str(work / "ssh.pid")}

    with (work / "sshd.log").open("w+") as log:
        daemon = subprocess.Popen(["/usr/sbin/sshd", "-D", "-e", "-f", str(sshd_config)],
                                  stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(100):
                if (work / "sshd.pid").exists():
                    break
                if daemon.poll() is not None:
                    raise RuntimeError("Test sshd failed to start")
                time.sleep(0.05)
            else:
                raise TimeoutError("Test sshd did not become ready")
            yield source, env
        except BaseException:
            log.seek(0)
            print(log.read(), file=sys.stderr)
            raise
        finally:
            daemon.terminate()
            daemon.wait(timeout=10)


def check_transfers(work, source, env):
    local = work / "recovery copies"
    pull = [sys.executable, str(SCRIPTS / "pull-backups.py"), "test-clinic", "/clinic backups", str(local)]
    assert subprocess.run(pull, env=env, timeout=30).returncode != 0
    assert not list(local.glob("nexcal-*"))
    old = snapshot(source, 4, b"previous verified copy")
    subprocess.run(pull, env=env, check=True, timeout=30)
    old_stat = (local / old.name / "clinic.dump").stat()
    newest = snapshot(source, 2, b"transfer fixture\n" * 131_072, SUMMARY, PROOF, CHECKS)
    interrupted = subprocess.Popen(pull, env={**env, "TEST_SLOW": "1"})
    try:
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline and interrupted.poll() is None:
            partial_bytes = sum(p.stat().st_size for p in local.glob(".partial-*/clinic.dump"))
            if 0 < partial_bytes < (newest / "clinic.dump").stat().st_size:
                transport_pid = int((work / "ssh.pid").read_text())
                subprocess.run(pull, env=env, check=True, timeout=5)
                assert not (local / newest.name).exists()
                os.kill(transport_pid, signal.SIGKILL)
                break
            time.sleep(0.02)
        else:
            raise AssertionError("No in-flight partial download observed")
        assert interrupted.wait(timeout=15) != 0
    finally:
        if interrupted.poll() is None:
            interrupted.kill()
            interrupted.wait()

    assert list(local.glob("nexcal-*")) == [local / old.name]
    assert (local / old.name / "clinic.dump").read_bytes() == b"previous verified copy"
    health = subprocess.check_output(["sh", str(SCRIPTS / "check-backup.sh"), str(local)], text=True)
    assert old.name in health
    stale = local / ".partial-pull-abcd1234"
    stale.mkdir()
    (stale / HISTORY).write_bytes(b"partial")
    (stale / OPERATIONS).write_bytes(b"partial")
    (stale / MIDTRANS).write_bytes(b"partial")
    subprocess.run(pull, env=env, check=True, timeout=30)
    assert not stale.exists()
    for filename in ("clinic.dump", "backup-started-at.utc", "SHA256SUMS", HISTORY, OPERATIONS, MIDTRANS):
        assert (local / newest.name / filename).read_bytes() == (newest / filename).read_bytes()
    new_stat = (local / newest.name / "clinic.dump").stat()
    subprocess.run(pull, env=env, check=True, timeout=30)
    assert {p.name for p in local.glob("nexcal-*")} == {old.name, newest.name}
    for name, before in [(old.name, old_stat), (newest.name, new_stat)]:
        after = (local / name / "clinic.dump").stat()
        assert (after.st_ino, after.st_mtime_ns) == (before.st_ino, before.st_mtime_ns)
    assert newest.name in subprocess.check_output(
        ["sh", str(SCRIPTS / "check-backup.sh"), str(local)], text=True)
    (local / newest.name / HISTORY).write_bytes(SUMMARY.replace(b"4 ", b"3 "))
    assert subprocess.run(pull, env=env, timeout=30).returncode != 0
    (local / newest.name / HISTORY).write_bytes(SUMMARY)
    (local / newest.name / OPERATIONS).write_bytes(PROOF.replace(b" 2 ", b" 1 "))
    assert subprocess.run(pull, env=env, timeout=30).returncode != 0
    (local / newest.name / OPERATIONS).write_bytes(PROOF)
    (local / newest.name / MIDTRANS).write_bytes(CHECKS.replace(b"3 ", b"2 "))
    assert subprocess.run(pull, env=env, timeout=30).returncode != 0
    (local / newest.name / MIDTRANS).write_bytes(CHECKS)
    # Only the pinned key changes between these two pulls.
    known_hosts = work / "known_hosts"
    trusted_pin = known_hosts.read_text()
    known_hosts.write_text(trusted_pin.split()[0] + " " + (work / "client.pub").read_text())
    waiting = snapshot(source, 1.5, b"verify host identity", SUMMARY, PROOF)
    assert subprocess.run(pull, env=env, timeout=30).returncode != 0
    assert not (local / waiting.name).exists()
    known_hosts.write_text(trusted_pin)
    subprocess.run(pull, env=env, check=True, timeout=30)
    assert (local / waiting.name / "clinic.dump").read_bytes() == b"verify host identity"
    assert (local / waiting.name / HISTORY).read_bytes() == SUMMARY
    assert (local / waiting.name / OPERATIONS).read_bytes() == PROOF
    assert not (local / waiting.name / MIDTRANS).exists()
    broken = snapshot(source, 1, b"original archive")
    (broken / "clinic.dump").write_bytes(b"truncated")
    changed_time = snapshot(source, 0.5, b"original archive with changed timestamp")
    (changed_time / "backup-started-at.utc").write_text("2000-01-01T00:00:00Z\n")
    stripped = snapshot(source, 0.45, b"missing entry")
    (stripped / HISTORY).write_bytes(SUMMARY)
    missing = snapshot(source, 0.4, b"missing sidecar", SUMMARY)
    (missing / HISTORY).unlink()
    malformed = snapshot(source, 0.35, b"bad format", b"4 " + b"f" * 64)
    duplicate = snapshot(source, 0.3, b"duplicate entry", SUMMARY)
    with (duplicate / "SHA256SUMS").open("a") as manifest:
        manifest.write(f"{hashlib.sha256(SUMMARY).hexdigest()}  {HISTORY}\n")
    linked = snapshot(source, 0.25, SUMMARY, SUMMARY)
    (linked / HISTORY).unlink()
    (linked / HISTORY).symlink_to("clinic.dump")
    no_checksum = snapshot(source, 0.20, b"unlisted operations", SUMMARY)
    (no_checksum / OPERATIONS).write_bytes(PROOF)
    no_proof = snapshot(source, 0.18, b"missing operations", SUMMARY, PROOF)
    (no_proof / OPERATIONS).unlink()
    bad_count = snapshot(source, 0.16, b"bad count", SUMMARY, PROOF.replace(b" 2 ", b" 02 "))
    duplicated = snapshot(source, 0.14, b"duplicate operations", SUMMARY, PROOF)
    with (duplicated / "SHA256SUMS").open("a") as manifest:
        manifest.write(f"{hashlib.sha256(PROOF).hexdigest()}  {OPERATIONS}\n")
    symlink = snapshot(source, 0.12, PROOF, SUMMARY, PROOF)
    (symlink / OPERATIONS).unlink()
    (symlink / OPERATIONS).symlink_to("clinic.dump")
    unlisted = snapshot(source, 0.10, b"unlisted Midtrans", SUMMARY, PROOF)
    (unlisted / MIDTRANS).write_bytes(CHECKS)
    lost = snapshot(source, 0.08, b"missing Midtrans", SUMMARY, PROOF, CHECKS)
    (lost / MIDTRANS).unlink()
    altered = snapshot(source, 0.06, b"changed Midtrans", SUMMARY, PROOF, CHECKS)
    (altered / MIDTRANS).write_bytes(CHECKS.replace(b"3 ", b"2 "))
    invalid = snapshot(source, 0.04, b"bad Midtrans format", SUMMARY, PROOF, CHECKS.upper())
    valid = snapshot(source, 0, b"following valid archive", SUMMARY, PROOF, CHECKS)
    assert subprocess.run(pull, env=env, timeout=30).returncode != 0
    for directory in (broken, changed_time, stripped, missing, malformed, duplicate, linked,
                      no_checksum, no_proof, bad_count, duplicated, symlink, unlisted, lost, altered, invalid):
        assert not (local / directory.name).exists(), directory.name
    assert (local / valid.name / "clinic.dump").read_bytes() == b"following valid archive"
    assert (local / valid.name / HISTORY).read_bytes() == SUMMARY
    assert (local / valid.name / OPERATIONS).read_bytes() == PROOF
    assert (local / valid.name / MIDTRANS).read_bytes() == CHECKS
    print(f"Interrupted after {partial_bytes} bytes; valid copies survived retry and corruption.")


if __name__ == "__main__":
    os.umask(0o022)  # Make synthetic source files readable by the unprivileged SFTP account.
    # sshd checks every parent of the chroot; /tmp is writable by other users.
    # Use an executable filesystem too, since /run can be mounted noexec.
    with tempfile.TemporaryDirectory(prefix="nexcal-sftp-", dir="/var/lib") as directory:
        work = Path(directory)
        with sftp_server(work) as (source, env):
            check_transfers(work, source, env)
