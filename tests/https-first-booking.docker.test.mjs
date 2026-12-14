import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { clinicDocker } from "./fixtures/clinic-docker.mjs";
import { clinicHttps } from "./fixtures/clinic-https.mjs";
import { bookFirstVisit, verifyPrivateVisit } from "./fixtures/https-first-booking.mjs";

const run = promisify(execFile);

async function prepareClinic(t) {
  const directory = await mkdtemp(join(tmpdir(), "nexcal-https-"));
  try {
    const https = await clinicHttps(t, directory);
    const clinic = await clinicDocker(t, directory, https.origin);
    return { directory, https, clinic };
  } finally {
    // The Compose teardown hook needs its temporary env file until it finishes.
    t.after(() => rm(directory, { recursive: true, force: true }));
  }
}

test("a clinic's first booking and private patient link survive an app restart behind HTTPS", { timeout: 360_000 }, async t => {
  const { directory, https, clinic } = await prepareClinic(t);
  const { origin, browser, cert, lookup, setUpstream } = https;
  const { docker, compose, sql, identifyDb, locateUpstream, expectedImage } = clinic;
  clinic.up();
  setUpstream(locateUpstream());
  const db = identifyDb();
  const app = compose(["ps", "-q", "app"]);
  assert.equal(docker(["inspect", "-f", "{{.Image}}", app]), expectedImage);
  const version = compose(["exec", "-T", "app", "node", "-p", "require('./package.json').version"]);
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const started = docker(["inspect", "-f", "{{.State.StartedAt}}", app]);
  assert.equal(sql("SELECT count(*) FROM users"), "0");
  assert.equal(sql("SELECT count(*) FROM bookings"), "0");
  const owner = { organization: "Klinik Simulasi HTTPS", name: "Dina Simulasi", email: "owner@example.invalid", password: randomUUID() };
  compose(["exec", "-T", "app", "node", "prisma/first-owner.mjs", "--stdin"], JSON.stringify(owner));

  // Run the actual checker shipped in this image from outside the application network.
  const checker = join(directory, "check-public-https.mjs");
  await writeFile(checker, compose(["exec", "-T", "app", "cat", "scripts/check-public-https.mjs"]));
  async function checkPublicRoutes() {
    const { stdout } = await run(process.execPath, ["--require", lookup, checker, origin], {
      env: { ...process.env, NEXT_PUBLIC_APP_URL: origin, NODE_EXTRA_CA_CERTS: cert }, timeout: 30_000,
    });
    assert.ok(stdout.includes(origin + "/api/gcal/callback") && stdout.includes(origin + "/api/payment/callback"));
  }
  await checkPublicRoutes();
  // Browser action errors can quote DOM fragments or the current URL.
  async function browserStep(action, ...inputs) {
    try {
      return await action(browser, origin, ...inputs);
    } catch (error) {
      const message = error.message.replaceAll(owner.password, "[redacted]")
        .replace(/(?:https?:\/\/[^\s/"'<>]+)?\/booking\/manage\/[^\s"'<>]+/gi, "[private link]");
      throw Error(message);
    }
  }
  const visit = await browserStep(bookFirstVisit, owner);
  assert.equal(sql("SELECT count(*) FROM bookings"), "1");
  const bookingId = sql("SELECT id FROM bookings");
  assert.ok(bookingId);
  await browserStep(verifyPrivateVisit, visit);

  compose(["restart", "app"]);
  const deadline = Date.now() + 90_000;
  while (docker(["inspect", "-f", "{{.State.Health.Status}}", app]) !== "healthy") {
    assert.ok(Date.now() < deadline, "Application readiness did not recover after the restart.");
    await delay(1000);
  }
  setUpstream(locateUpstream());
  assert.notEqual(docker(["inspect", "-f", "{{.State.StartedAt}}", app]), started);
  assert.deepEqual(identifyDb(), db);
  await checkPublicRoutes();
  await browserStep(verifyPrivateVisit, visit);
  assert.equal(sql("SELECT count(*) FROM bookings"), "1");
  assert.equal(sql("SELECT id FROM bookings"), bookingId);
  t.diagnostic(`NexCal v${version} · ${expectedImage.slice(0, 19)} · ${origin} · ${owner.organization} · ${visit.providerName} · ${visit.serviceName} · ${visit.dateLabel} ${visit.time} (${visit.timezone})`);
  t.diagnostic("Reservasi 0 → 1 → 1. Tautan privat berhasil dibuka dalam sesi baru sebelum dan sesudah aplikasi dimulai ulang.");
});
