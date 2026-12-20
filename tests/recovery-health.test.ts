import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readRecoveryHealth } from "../src/lib/backup-health";

const now = Date.parse("2026-12-14T12:00:00Z");
const hour = 3600000;
const ago = (hours: number) => new Date(now - hours * hour).toISOString();
const success = (hours: number) => ({
  state: "success", at: ago(hours), lastSuccessAt: ago(hours), operationsVerified: true, midtransVerified: true,
});
const copy = { state: "ok", startedAt: ago(1) };
const weekly = success(18);
const report = { checkedAt: ago(0), copy, weekly };

test("the owner sees independent restore, copy and report ages even when the reporter stops", async t => {
  const directory = mkdtempSync(join(tmpdir(), "nexcal-recovery-"));
  const file = join(directory, "recovery.json");
  const previous = process.env.NEXCAL_RECOVERY_HEALTH_FILE;
  process.env.NEXCAL_RECOVERY_HEALTH_FILE = file;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXCAL_RECOVERY_HEALTH_FILE;
    else process.env.NEXCAL_RECOVERY_HEALTH_FILE = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const check = async (states: string[], value?: unknown, time = now) => {
    if (value !== undefined) writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    const result = await readRecoveryHealth(time);
    assert.deepEqual([result.copy.state, result.weekly.state], states);
    assert.ok(!JSON.stringify(result).includes("PRIVATE"));
    return result;
  };
  await check(["unknown", "unknown"]);
  await check(["ok", "success"], { ...report, copy: { ...copy, startedAt: ago(26) }, weekly: success(192) });
  await check(["stale", "stale"], undefined, now + 1);
  await check(["ok", "success"], report);
  await check(["stale", "success"], undefined, now + 26 * hour);
  await check(["offline", "offline"], undefined, now + 26 * hour + 1);
  await check(["disconnected", "disconnected"], { unavailable: true });
  await check(["failed", "success"], { ...report, copy: { state: "failed", startedAt: null } });
  await check(["ok", "unverified"], { ...report, weekly: { ...weekly, operationsVerified: false } });
  await check(["ok", "unverified"], { ...report, weekly: { ...weekly, midtransVerified: false } });
  // Reports from v2.35.0 only cover desk requests and WhatsApp handoffs.
  await check(["ok", "unverified"], { ...report, weekly: { ...weekly, midtransVerified: undefined } });
  for (const state of ["failed", "interrupted", "running"]) {
    const result = await check(["stale", state], { ...report, copy: { ...copy, startedAt: ago(27) },
      weekly: { state, at: ago(1), lastSuccessAt: ago(48), operationsVerified: false } });
    assert.equal(result.weekly.lastSuccessAt?.toISOString(), ago(48));
  }
  for (const state of ["unknown", "invalid"]) {
    await check(["ok", state], { ...report,
      weekly: { state, at: null, lastSuccessAt: null, operationsVerified: false } });
  }
  for (const bad of [
    "{", JSON.stringify(report) + " ".repeat(1024),
    { ...report, checkedAt: ago(-1) }, { ...report, checkedAt: ago(2) },
    { ...report, copy: { ...copy, startedAt: null } }, { ...report, copy: { ...copy, state: "failed" } },
    { ...report, weekly: { ...weekly, lastSuccessAt: ago(24) } },
    { ...report, weekly: { ...weekly, state: "failed" } },
    { ...report, weekly: { ...weekly, state: "failed", operationsVerified: false } },
    { ...report, weekly: { ...weekly, midtransVerified: "PRIVATE" } },
    { ...report, weekly: { ...weekly, state: "running", operationsVerified: false, lastSuccessAt: ago(1) } },
    { ...report, weekly: success(-1) }, { ...report, weekly: { ...weekly, path: "PRIVATE" } },
    { ...report, private: "PRIVATE" },
  ]) await check(["invalid", "invalid"], bad);
  await check(["ok", "success"], report);
  rmSync(file);
  if (process.platform !== "win32") {
    const other = join(directory, "other");
    writeFileSync(other, JSON.stringify(report));
    symlinkSync(other, file);
    await check(["invalid", "invalid"]);
    rmSync(file);
  }
  mkdirSync(file);
  await check(["invalid", "invalid"]);
});
