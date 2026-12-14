import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const shell = process.platform === "win32" ? "C:/Program Files/Git/bin/sh.exe" : "sh";
const hour = 3600000;
const iso = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

test("the clinic gets only the verification outcome and dates of its latest backup", async t => {
  const base = mkdtempSync(join(tmpdir(), "nexcal-health-"));
  const backups = join(base, "operator private");
  const health = join(base, "summary");
  const file = join(health, "backup.json");
  const previous = process.env.NEXCAL_BACKUP_HEALTH_FILE;
  process.env.NEXCAL_BACKUP_HEALTH_FILE = file;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXCAL_BACKUP_HEALTH_FILE;
    else process.env.NEXCAL_BACKUP_HEALTH_FILE = previous;
    rmSync(base, { recursive: true, force: true });
  });
  function report(directory = health) {
    return spawnSync(shell, ["scripts/report-backup-health.sh", backups.replaceAll("\\", "/"), directory.replaceAll("\\", "/")],
      { encoding: "utf8", timeout: 12000 });
  }
  function snapshot(startedAt: string) {
    const dir = join(backups, "nexcal-" + startedAt.replaceAll(/[-:]/g, "") + "-abcdefgh");
    mkdirSync(dir, { recursive: true });
    const files = { "clinic.dump": "PRIVATE-PATIENT", "backup-started-at.utc": startedAt + "\n" };
    const manifest = Object.entries(files).map(([name, body]) => {
      writeFileSync(join(dir, name), body);
      return createHash("sha256").update(body).digest("hex") + "  " + name + "\n";
    }).join("");
    writeFileSync(join(dir, "SHA256SUMS"), manifest);
    return dir;
  }
  function check(state: "ok" | "stale" | "failed", startedAt: string | null) {
    const run = report();
    assert.equal(run.status, state === "ok" ? 0 : 1, run.stderr);
    assert.deepEqual(readdirSync(health), ["backup.json"]);
    const raw = readFileSync(file, "utf8");
    assert.doesNotMatch(raw + run.stdout + run.stderr, /PRIVATE|operator private|abcdefgh|clinic\.dump/);
    const data = JSON.parse(raw);
    assert.deepEqual(data, { state, checkedAt: data.checkedAt, startedAt });
    assert.ok(Math.abs(Date.now() - Date.parse(data.checkedAt)) < 30000);
  }
  const started = iso(Date.now() - hour);
  const valid = snapshot(started);
  check("ok", started);

  const { readBackupHealth } = await import("../src/lib/backup-health");
  assert.equal((await readBackupHealth()).state, "ok");
  writeFileSync(join(valid, "clinic.dump"), "changed after transfer");
  check("failed", null);
  assert.equal((await readBackupHealth()).state, "failed");
  const next = iso(Date.now() - 10000);
  snapshot(next);
  check("ok", next);
  assert.equal((await readBackupHealth()).startedAt?.toISOString(), new Date(next).toISOString());
  snapshot(iso(Date.now() + hour));
  check("failed", null);
  rmSync(backups, { recursive: true, force: true });
  check("failed", null);
  const old = iso(Date.now() - 27 * hour);
  snapshot(old);
  check("stale", old);
  assert.equal((await readBackupHealth()).state, "stale");

  const recent = iso(Date.now() - 5000);
  const current = snapshot(recent);
  check("ok", recent);
  for (const unsafe of [backups, join(backups, "health"), base]) {
    assert.equal(report(unsafe).status, 1);
    assert.ok(!readdirSync(unsafe === base ? base : backups).includes("backup.json"));
  }
  assert.ok(!readdirSync(backups).includes("health"));
  const other = join(base, "not dedicated");
  mkdirSync(other);
  writeFileSync(join(other, ".env"), "PRIVATE");
  assert.equal(report(other).status, 1);
  assert.deepEqual(readdirSync(other), [".env"]);
  if (process.platform !== "win32") {
    const dump = join(current, "clinic.dump");
    rmSync(dump);
    writeFileSync(join(base, "private"), "PRIVATE-PATIENT");
    symlinkSync(join(base, "private"), dump);
    check("failed", null);
    rmSync(dump);
    assert.equal(spawnSync("mkfifo", [dump]).status, 0);
    check("failed", null);
    rmSync(file);
    symlinkSync(join(base, "private"), file);
    assert.equal((await readBackupHealth()).state, "failed");
    rmSync(file);
    assert.equal(spawnSync("mkfifo", [file]).status, 0);
    assert.equal((await readBackupHealth()).state, "failed");
  }
});

test("an absent, obsolete or malformed health report cannot claim a healthy backup", async t => {
  const { readBackupHealth } = await import("../src/lib/backup-health");
  const directory = mkdtempSync(join(tmpdir(), "nexcal-health-input-"));
  const file = join(directory, "backup.json");
  const previous = process.env.NEXCAL_BACKUP_HEALTH_FILE;
  process.env.NEXCAL_BACKUP_HEALTH_FILE = file;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXCAL_BACKUP_HEALTH_FILE;
    else process.env.NEXCAL_BACKUP_HEALTH_FILE = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  assert.deepEqual(await readBackupHealth(), { state: "unknown", startedAt: null, checkedAt: null });
  const now = Date.now();
  const ok = { state: "ok", checkedAt: iso(now), startedAt: iso(now - hour) };
  writeFileSync(file, JSON.stringify({ ...ok, startedAt: iso(now - 27 * hour) }));
  assert.equal((await readBackupHealth()).state, "stale");
  for (const invalid of ["{", JSON.stringify(ok) + " ".repeat(4096), ...[
    { ...ok, checkedAt: iso(now + hour) }, { ...ok, checkedAt: iso(now - 2 * hour) },
    { ...ok, startedAt: "2026-02-31T12:00:00Z" }, { ...ok, startedAt: null }, { ...ok, state: "missing" },
    { ...ok, detail: "PRIVATE" },
  ].map(item => JSON.stringify(item))]) {
    writeFileSync(file, invalid);
    assert.deepEqual(await readBackupHealth(), { state: "failed", startedAt: null, checkedAt: null });
  }
  rmSync(file);
  mkdirSync(file);
  assert.equal((await readBackupHealth()).state, "failed");
});
