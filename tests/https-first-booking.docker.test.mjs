import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { bookFirstVisit, verifyPrivateVisit } from "./fixtures/https-first-booking.mjs";
import { prepareLocalHttps } from "./fixtures/local-https.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const host = "reservasi.nexcal.test";

test("a clinic's first booking and private patient link survive an app restart behind HTTPS", { timeout: 360_000 }, async t => {
  assert.ok(process.env.NEXCAL_SMOKE_IMAGE, "Set NEXCAL_SMOKE_IMAGE to the local production image to test.");
  const project = "nexcal-https-" + randomUUID();
  const directory = await mkdtemp(join(tmpdir(), project));
  let browser, closeProxy, stopClinic;
  t.after(async () => {
    const failures = [];
    for (const release of [() => browser?.close(), closeProxy, stopClinic, () => rm(directory, { recursive: true, force: true })]) {
      if (!release) continue;
      try { await release(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "Could not clean up " + project);
  });
  const { key, cert, lookup } = await prepareLocalHttps(directory, host);
  const pem = await readFile(cert);
  const pin = createHash("sha256").update(new X509Certificate(pem).publicKey.export({ format: "der", type: "spki" })).digest("base64");
  let upstreamPort;
  const proxy = createServer({ key: await readFile(key), cert: pem }, (incoming, outgoing) => {
    const authority = host + ":" + proxy.address().port;
    if (incoming.headers.host !== authority || !upstreamPort) {
      outgoing.writeHead(503).end();
      return;
    }
    const upstream = request({ hostname: "127.0.0.1", port: upstreamPort, path: incoming.url, method: incoming.method,
      headers: { ...incoming.headers, host: authority, "x-forwarded-host": authority, "x-forwarded-proto": "https",
        "x-forwarded-port": String(proxy.address().port), "x-forwarded-for": "127.0.0.1" } }, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.on("error", () => outgoing.destroy());
      response.pipe(outgoing);
    });
    upstream.on("error", () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    outgoing.on("close", () => { if (!outgoing.writableFinished) upstream.destroy(); });
    incoming.pipe(upstream);
  });
  await new Promise((resolve, reject) => proxy.once("error", reject).listen(0, "127.0.0.1", resolve));
  closeProxy = () => new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); });
  const origin = "https://" + host + ":" + proxy.address().port;

  const envFile = join(directory, ".env");
  await writeFile(envFile, "", { mode: 0o600 });
  const env = { ...process.env, NEXCAL_IMAGE: process.env.NEXCAL_SMOKE_IMAGE, APP_BIND_ADDRESS: "127.0.0.1", APP_PORT: "0",
    NEXT_PUBLIC_APP_URL: origin, NEXCAL_TIMEZONE: "Asia/Jakarta", AUTH_SECRET: randomUUID(),
    POSTGRES_USER: "clinic", POSTGRES_DB: "clinic", POSTGRES_PASSWORD: randomUUID(), SEED_PASSWORD: "",
    NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" };
  const args = ["compose", "-p", project, "--env-file", envFile, "-f", "docker-compose.prod.yml", "-f", "docker-compose.image.yml"];
  function docker(command, input) {
    try {
      return execFileSync("docker", command, { cwd: root, env, input, timeout: 150_000, encoding: "utf8", stdio: "pipe" }).trim();
    } catch {
      // Child output can include private settings and bearer links. Identify the operation only.
      const operation = command[0] === "compose" ? command[args.length] : command[0];
      throw Error("Docker failed during " + operation + " for " + project);
    }
  }
  const compose = (command, input) => docker([...args, ...command], input);
  const sql = statement => compose(["exec", "-T", "db", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "clinic", "-d", "clinic"], statement);
  function identifyDb() {
    const container = compose(["ps", "-q", "db"]);
    const volume = docker(["inspect", "-f", '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}', container]);
    assert.equal(volume, project + "_postgres_data");
    return { container, volume };
  }
  function locateUpstream() {
    const binding = /^127\.0\.0\.1:(\d+)$/.exec(compose(["port", "app", "3000"]));
    assert.ok(binding, "Expected the application's private, dynamic loopback port.");
    return Number(binding[1]);
  }
  const expectedImage = docker(["image", "inspect", "-f", "{{.Id}}", env.NEXCAL_IMAGE]);
  stopClinic = () => compose(["down", "--volumes"]);
  compose(["up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "100"]);
  upstreamPort = locateUpstream();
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
  browser = await chromium.launch({
    ...(process.env.NEXCAL_BROWSER_EXECUTABLE ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" }),
    args: ["--no-proxy-server", "--host-resolver-rules=MAP " + host + " 127.0.0.1", "--ignore-certificate-errors-spki-list=" + pin],
  });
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
  upstreamPort = locateUpstream();
  assert.notEqual(docker(["inspect", "-f", "{{.State.StartedAt}}", app]), started);
  assert.deepEqual(identifyDb(), db);
  await checkPublicRoutes();
  await browserStep(verifyPrivateVisit, visit);
  assert.equal(sql("SELECT count(*) FROM bookings"), "1");
  assert.equal(sql("SELECT id FROM bookings"), bookingId);
  t.diagnostic(`NexCal v${version} · ${expectedImage.slice(0, 19)} · ${origin} · ${owner.organization} · ${visit.providerName} · ${visit.serviceName} · ${visit.dateLabel} ${visit.time} (${visit.timezone})`);
  t.diagnostic("Reservasi 0 → 1 → 1. Tautan privat berhasil dibuka dalam sesi baru sebelum dan sesudah aplikasi dimulai ulang.");
});
