import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clinicDocker } from "./fixtures/clinic-docker.mjs";

function diagnose(clinic) {
  const result = spawnSync("sh", ["scripts/check-startup.sh", ...clinic.args.slice(1)], {
    env: { ...clinic.env, MSYS_NO_PATHCONV: "1" }, encoding: "utf8", timeout: 25_000,
  });
  assert.ifError(result.error);
  for (const value of [clinic.env.POSTGRES_PASSWORD, clinic.env.AUTH_SECRET]) {
    assert.ok(!(result.stdout + result.stderr).includes(value), "diagnostic leaked credentials");
  }
  return result;
}

test("an unavailable database blocks startup and identifies the failing service without printing secrets", async t => {
  const clinic = await delayedClinic(t, {
    entrypoint: ["sleep", "120"],
    stop_grace_period: "1s", // This case has no PostgreSQL process or data to flush.
    healthcheck: { interval: "1s", timeout: "1s", retries: 2, start_period: "1s" },
  });
  assert.throws(() => clinic.up(), /Docker failed during up/);
  const failed = diagnose(clinic);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /PostgreSQL.*unhealthy/);
  assert.equal(clinic.compose(["ps", "-q", "--status", "running", "app"]), "");
});

async function delayedClinic(t, db) {
  const directory = await mkdtemp(join(tmpdir(), "nexcal-delay-"));
  try {
    const override = join(directory, "delay.json");
    await writeFile(override, JSON.stringify({ services: { db } }));
    return await clinicDocker(t, directory, "http://127.0.0.1", { override });
  } finally {
    t.after(() => rm(directory, { recursive: true, force: true }));
  }
}

test("Compose waits for a slow database shutdown without killing the server", async t => {
  // Keep a real PostgreSQL child running while the test init process delays the stop signal.
  const clinic = await delayedClinic(t, {
    stop_signal: "SIGTERM",
    entrypoint: ["sh", "-ec", `
      docker-entrypoint.sh postgres &
      server=$$!
      trap 'sleep 14; kill -INT "$$server"; wait "$$server"; exit 0' TERM
      wait "$$server"
    `],
  });
  clinic.up("db");
  const { container } = clinic.identifyDb();
  clinic.sql("CREATE TABLE shutdown_probe AS SELECT 42 AS value");
  clinic.compose(["stop", "db"]);
  assert.equal(clinic.docker(["inspect", "-f", "{{.State.ExitCode}}", container]), "0", "database was killed");
  clinic.up("db");
  assert.equal(clinic.sql("SELECT value FROM shutdown_probe"), "42");
});

test("a slow database start keeps the app waiting until PostgreSQL accepts connections", async t => {
  // Exceed the former ten five-second probes without throttling the host or touching other clinics.
  const clinic = await delayedClinic(t, {
    entrypoint: ["sh", "-ec", "sleep 65; exec docker-entrypoint.sh postgres"],
  });
  const start = Date.now();
  clinic.up();
  assert.ok(Date.now() - start >= 65_000);
  assert.equal(clinic.sql("SELECT count(*) FROM bookings"), "0");
  const port = clinic.locateUpstream();
  const ready = await fetch("http://127.0.0.1:" + port + "/api/health/ready", { signal: AbortSignal.timeout(5000) });
  assert.equal(ready.status, 200);
  const check = diagnose(clinic);
  assert.equal(check.status, 0);
  assert.match(check.stdout, /NexCal.*healthy/);
});
