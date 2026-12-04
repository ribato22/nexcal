"""Exercise the shipped Monit rule with real checksums and loopback-only SMTP."""

import asyncio
import hashlib
import shutil
import subprocess
import sys
import tempfile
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

    async def expect(self, event, reason):
        recipients, message = await asyncio.wait_for(self.messages.get(), timeout=30)
        assert recipients == ["operator@example.invalid"], recipients
        assert event in message["Subject"], message["Subject"]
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


def publish(root, hours_ago, dump, corrupt=False):
    stamp = datetime.now(timezone.utc) - timedelta(hours=hours_ago)
    name = f"nexcal-{stamp:%Y%m%dT%H%M%SZ}-fixture"
    partial = root / (".partial-" + name)
    partial.mkdir()
    timestamp = f"{stamp:%Y-%m-%dT%H:%M:%SZ}\n".encode()
    (partial / "backup-started-at.utc").write_bytes(timestamp)
    (partial / "clinic.dump").write_bytes(dump)
    (partial / "SHA256SUMS").write_text(
        f"{hashlib.sha256(dump).hexdigest()}  clinic.dump\n"
        f"{hashlib.sha256(timestamp).hexdigest()}  backup-started-at.utc\n"
    )
    if corrupt:
        with (partial / "clinic.dump").open("ab") as archive:
            archive.write(b"altered in transit")
    partial.rename(root / name)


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


if __name__ == "__main__":
    dump = Path(sys.argv[1]).read_bytes() if len(sys.argv) == 2 else b"synthetic backup"
    with tempfile.TemporaryDirectory(prefix="nexcal-alerts-", dir="/tmp") as directory:
        asyncio.run(exercise(Path(directory), dump))
    print("Stale and corrupt archives each alerted once and recovered with the next valid backup.")
