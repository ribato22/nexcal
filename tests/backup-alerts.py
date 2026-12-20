"""Exercise the shipped Monit rule with real checksums and loopback-only SMTP."""

import argparse
import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timedelta, timezone
from email import policy
from email.parser import BytesParser
from pathlib import Path

from aiosmtpd.smtp import SMTP


REPO = Path(__file__).resolve().parents[1]


class Inbox:
    def __init__(self):
        self.messages = asyncio.Queue()

    async def handle_DATA(self, server, session, envelope):
        message = BytesParser(policy=policy.default).parsebytes(envelope.content)
        self.messages.put_nowait((envelope.rcpt_tos, message))
        return "250 OK"

    async def expect(self, event, reason, service=None):
        recipients, message = await asyncio.wait_for(self.messages.get(), timeout=30)
        assert recipients == ["operator@example.invalid"], recipients
        assert event in message["Subject"], message["Subject"]
        if service:
            assert service in message["Subject"], message["Subject"]
        body = message.get_content()
        assert reason in body, body
        print(f"{message['Subject']} ({reason})", flush=True)

    async def expect_no_repeat(self):
        # With the test's 1-second poll, the production rule runs every 5 seconds.
        await asyncio.sleep(11)
        assert self.messages.empty(), "unexpected repeated notification"


async def check_healthy(command):
    status = await asyncio.to_thread(
        subprocess.check_output, [*command, "status", "nexcal-backup"], text=True, timeout=10
    )
    assert any(line.split() == ["status", "OK"] for line in status.splitlines()), status


def publish(root, hours_ago, dump, corrupt=False, history=None):
    stamp = datetime.now(timezone.utc) - timedelta(hours=hours_ago)
    name = f"nexcal-{stamp:%Y%m%dT%H%M%SZ}-fixture0"
    partial = root / (".partial-" + name)
    partial.mkdir()
    timestamp = f"{stamp:%Y-%m-%dT%H:%M:%SZ}\n".encode()
    (partial / "backup-started-at.utc").write_bytes(timestamp)
    (partial / "clinic.dump").write_bytes(dump)
    (partial / "SHA256SUMS").write_text(
        f"{hashlib.sha256(dump).hexdigest()}  clinic.dump\n"
        f"{hashlib.sha256(timestamp).hexdigest()}  backup-started-at.utc\n"
    )
    if history:
        summary = b"4 " + hashlib.sha256(b"history").hexdigest().encode() + b"\n"
        (partial / history).write_bytes(summary)
        with (partial / "SHA256SUMS").open("a") as manifest:
            manifest.write(f"{hashlib.sha256(summary).hexdigest()}  {history}\n")
    if corrupt:
        with (partial / (history or "clinic.dump")).open("ab") as archive:
            archive.write(b"altered in transit")
    partial.rename(root / name)
    return root / name


@asynccontextmanager
async def monitor(work, rule):
    inbox = Inbox()
    smtp = await asyncio.get_running_loop().create_server(lambda: SMTP(inbox), "127.0.0.1", 0)
    async with smtp:
        config = work / "monitrc"
        config.write_text(
            f"set daemon 1\nset pidfile {work}/pid\nset idfile {work}/id\n"
            f"set statefile {work}/state\nset mailserver 127.0.0.1 port {smtp.sockets[0].getsockname()[1]}\n"
            f"set httpd unixsocket {work}/socket allow tester:localfixture\n" + rule
        )
        config.chmod(0o600)
        command = ["monit", "-B", "-c", str(config)]
        subprocess.run([*command, "-t"], check=True)
        with (work / "log").open("w+") as log:
            daemon = subprocess.Popen([*command, "-I"], stdout=log, stderr=subprocess.STDOUT)
            try:
                yield inbox, command
            except Exception:
                log.seek(0)
                print(log.read(), file=sys.stderr)
                raise
            finally:
                daemon.terminate()
                try:
                    await asyncio.to_thread(daemon.wait, timeout=10)
                except subprocess.TimeoutExpired:
                    daemon.kill()
                    daemon.wait()
                    raise


async def exercise(work, dump):
    backups = work / "backups"
    backups.mkdir()
    publish(backups, 27, dump)
    (backups / ".partial-nexcal-ongoing").mkdir()
    checker = work / "check-backup.sh"
    shutil.copyfile(REPO / "scripts/check-backup.sh", checker)
    rule = (REPO / "deploy/monit/nexcal-backup").read_text()
    rule = rule.replace("/usr/local/lib/nexcal/check-backup.sh", str(checker))
    rule = rule.replace("/srv/cadangan/klinik", str(backups))
    async with monitor(work, rule) as (inbox, command):
        await inbox.expect("Status failed", "melebihi 26 jam")
        await inbox.expect_no_repeat()
        publish(backups, 3, dump)
        await inbox.expect("Status succeeded", "Cadangan terverifikasi")
        await check_healthy(command)
        publish(backups, 2, dump, corrupt=True)
        await inbox.expect("Status failed", "Checksum")
        await inbox.expect_no_repeat()
        publish(backups, 1, dump)
        await inbox.expect("Status succeeded", "Cadangan terverifikasi")
        await check_healthy(command)
        for age, history in [(0.5, "series-history.v1"), (0.2, "midtrans-history.v1")]:
            publish(backups, age, dump, corrupt=True, history=history)
            await inbox.expect("Status failed", "Checksum")
            publish(backups, age / 2, dump, history=history)
            await inbox.expect("Status succeeded", "Cadangan terverifikasi")
            await check_healthy(command)


async def weekly(work):
    # This fixture controls the drill's exit status; the PostgreSQL integration test
    # exercises the same weekly entry point with a real archive.
    runner = work / "weekly-restore.py"
    shutil.copyfile(REPO / "scripts/weekly-restore.py", runner)
    (work / "restore-drill.sh").write_text('test -f "$1/restore-succeeds"\n')
    backups = work / "backups"
    backups.mkdir()
    archive = publish(backups, 1, b"weekly monitoring fixture")
    state = work / "weekly-state"
    run = [sys.executable, str(runner), "run", str(backups), str(state)]
    rule = (REPO / "deploy/monit/nexcal-weekly-restore").read_text()
    rule = rule.replace("/usr/local/lib/nexcal/weekly-restore.py", str(runner))
    rule = rule.replace("/var/lib/nexcal/weekly-restore", str(state))
    assert subprocess.run(run).returncode != 0
    (archive / "restore-succeeds").touch()
    for name in ("series-history.v1", "operations-history.v1", "midtrans-history.v1"):
        history = archive / name
        history.symlink_to("clinic.dump")
        assert subprocess.run(run).returncode != 0
        history.unlink()
    async with monitor(work, rule) as (inbox, _):
        await inbox.expect("Status failed", "Uji pulih gagal")
        await inbox.expect_no_repeat()
        subprocess.run(run, check=True)
        await inbox.expect("Status succeeded", "Uji pulih berhasil")
        status_file = state / "status.json"
        data = json.loads(status_file.read_text())
        old = (datetime.now(timezone.utc) - timedelta(days=9)).strftime("%Y-%m-%dT%H:%M:%SZ")
        data["last_success_at"] = data["last"]["started_at"] = data["last"]["finished_at"] = old
        status_file.write_text(json.dumps(data))
        await inbox.expect("Status failed", "lebih dari 8 hari")
        subprocess.run(run, check=True)
        await inbox.expect("Status succeeded", "Uji pulih berhasil")


def small_tmpfs(path):
    path = path.resolve(strict=True)
    fs_type = subprocess.check_output(["stat", "-f", "-c", "%T", path], text=True).strip()
    space = shutil.disk_usage(path)
    if not path.is_mount() or fs_type != "tmpfs" or not 0 < space.total <= 16 * 1024**2:
        raise ValueError(f"Use a dedicated tmpfs of at most 16 MiB for the disk pressure test: {path}")
    return path


@contextmanager
def low_space(fixture):
    # Allocate only on a verified small memory filesystem, outside any backup generation.
    space = shutil.disk_usage(fixture)
    assert space.free > space.total * 0.85
    filler = fixture / "disk-test-allocation"
    with filler.open("xb") as stream:
        try:
            os.posix_fallocate(stream.fileno(), 0, space.total * 9 // 10)
            free = shutil.disk_usage(fixture).free
            assert free < space.total * 0.15
            print(f"{fixture}: {free} of {space.total} bytes free", flush=True)
            yield
        finally:
            filler.unlink()
    recovered = shutil.disk_usage(fixture).free
    assert recovered > space.total * 0.85
    print(f"{fixture}: recovered to {recovered} of {space.total} bytes free", flush=True)


def archive_fingerprints(copies):
    generations = {}
    for archive in copies.iterdir():
        files = {}
        for path in archive.iterdir():
            info = path.stat()
            files[path.name] = (info.st_ino, info.st_mtime_ns, hashlib.sha256(path.read_bytes()).hexdigest())
        generations[archive.name] = files
    return generations


async def disk_alerts(copies_disk, restore_disk):
    copies_disk, restore_disk = small_tmpfs(copies_disk), small_tmpfs(restore_disk)
    assert copies_disk.stat().st_dev != restore_disk.stat().st_dev, "Supply two separate tmpfs mounts"
    copies_service, restore_service = "nexcal-backup-disk", "nexcal-restore-disk"
    copies_rule = (REPO / "deploy/monit" / copies_service).read_text().replace("/srv/cadangan", str(copies_disk))
    restore_rule = (REPO / "deploy/monit" / restore_service).read_text().replace("/var/lib/docker", str(restore_disk))
    with (tempfile.TemporaryDirectory(dir=copies_disk) as copies_fixture,
          tempfile.TemporaryDirectory(dir=restore_disk) as restore_fixture):
        copies = Path(copies_fixture) / "clinic"
        copies.mkdir()
        for age in (3, 2, 1):
            publish(copies, age, f"fixture from {age} hours ago".encode())
        before = archive_fingerprints(copies)
        assert len(before) == 3 and all(len(files) == 3 for files in before.values())
        with tempfile.TemporaryDirectory() as work:
            async with monitor(Path(work), copies_rule + "\n" + restore_rule) as (inbox, _):
                await inbox.expect_no_repeat()  # Both disks start healthy.
                with low_space(Path(copies_fixture)):
                    await inbox.expect("Resource limit matched", "space", copies_service)
                    with low_space(Path(restore_fixture)):
                        await inbox.expect("Resource limit matched", "space", restore_service)
                        await inbox.expect_no_repeat()
                    await inbox.expect("Resource limit succeeded", "space", restore_service)
                    await inbox.expect_no_repeat()
                await inbox.expect("Resource limit succeeded", "space", copies_service)
                await inbox.expect_no_repeat()
        assert archive_fingerprints(copies) == before
        print("Separate disks: exactly two alerts and two recoveries, all three generations unchanged.", flush=True)
        # When copies and restore scratch space share a filesystem, install just one rule.
        shared_restore = Path(copies_fixture) / "restore"
        shared_restore.mkdir()
        assert shared_restore.stat().st_dev == copies.stat().st_dev
        with tempfile.TemporaryDirectory() as work:
            async with monitor(Path(work), copies_rule) as (inbox, _):
                with low_space(shared_restore):
                    await inbox.expect("Resource limit matched", "space", copies_service)
                    await inbox.expect_no_repeat()
                await inbox.expect("Resource limit succeeded", "space", copies_service)
                await inbox.expect_no_repeat()
        assert archive_fingerprints(copies) == before
        digest = hashlib.sha256(json.dumps(before, sort_keys=True).encode()).hexdigest()
        print(f"Shared disk: exactly one alert and one recovery, all nine backup files unchanged ({digest}).", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dump", nargs="?", type=Path)
    parser.add_argument("--space-only", nargs=2, type=Path, metavar=("COPIES_TMPFS", "RESTORE_TMPFS"))
    args = parser.parse_args()
    if args.space_only:
        asyncio.run(disk_alerts(*args.space_only))
        sys.exit(0)
    dump = args.dump.read_bytes() if args.dump else b"synthetic backup"
    with tempfile.TemporaryDirectory(prefix="nexcal-alerts-", dir="/tmp") as directory:
        asyncio.run(exercise(Path(directory), dump))
    print("Stale and corrupt archives each alerted once and recovered with the next valid backup.")
    with tempfile.TemporaryDirectory(prefix="nexcal-weekly-alerts-", dir="/tmp") as directory:
        asyncio.run(weekly(Path(directory)))
    print("Failed and overdue restore drills alerted and recovered via the weekly Monit rule.")
