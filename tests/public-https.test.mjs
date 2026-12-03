import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const script = fileURLToPath(new URL("../scripts/check-public-https.mjs", import.meta.url));

test("operator verifies the clinic's public HTTPS routes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "nexcal-https-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = join(dir, "tls.key");
  const cert = join(dir, "tls.crt");
  const host = "reservasi.example.test";
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=" + host, "-addext", "subjectAltName=DNS:" + host, "-keyout", key, "-out", cert], { stdio: "ignore" });
  // Only the isolated child resolves the fixture domain on loopback.
  const lookup = join(dir, "fixture-dns.cjs");
  await writeFile(lookup, `const dns = require("node:dns");
    dns.lookup = (host, options, cb) => {
      if (host !== "${host}") throw Error("Unexpected destination");
      if (options.all) cb(null, [{ address: "127.0.0.1", family: 4 }]);
      else cb(null, "127.0.0.1", 4);
    };`);
  let scenario = "ok";
  const seen = [];
  const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    seen.push([req.method, req.url]);
    const send = (status, headers, body) => { res.writeHead(status, headers); res.end(body); };
    if (req.url === "/api/health/ready") {
      if (scenario === "unready") return send(503, { "Cache-Control": "no-store" });
      if (scenario === "html") return send(200, { "Content-Type": "text/html" }, "<html>Proxy</html>");
      return send(200, { "Cache-Control": "no-store" });
    }
    if (req.url === "/api/gcal/callback") {
      const redirectOrigin = scenario === "wrong-origin" ? "https://incorrect.example.test" : origin;
      return send(307, { Location: redirectOrigin + "/admin/settings?gcal=error" });
    }
    if (req.url === "/api/payment/callback" && scenario !== "redirect") {
      return send(200, { "Content-Type": "application/json" }, JSON.stringify({
        service: "NexCal Payment Webhook", status: "active", endpoint: "POST /api/payment/callback",
      }));
    }
    return send(302, { Location: "/login" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "https://" + host + ":" + server.address().port;
  async function check(arg = origin, extraEnv = {}) {
    const env = { ...process.env, NODE_EXTRA_CA_CERTS: cert, ...extraEnv };
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    if (!Object.hasOwn(extraEnv, "NEXT_PUBLIC_APP_URL")) delete env.NEXT_PUBLIC_APP_URL;
    try {
      const { stdout } = await run(process.execPath, ["--require", lookup, script, arg], { env });
      return { code: 0, output: stdout };
    } catch (error) {
      return { code: error.code, output: error.stdout + error.stderr };
    }
  }

  await t.test("prints both registration URLs and makes only the three anonymous GETs", async () => {
    const result = await check(origin, { NEXT_PUBLIC_APP_URL: origin });
    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes(origin + "/api/gcal/callback"));
    assert.ok(result.output.includes(origin + "/api/payment/callback"));
    assert.deepEqual(seen, [["GET", "/api/health/ready"], ["GET", "/api/gcal/callback"], ["GET", "/api/payment/callback"]]);
  });
  await t.test("rejects a bad origin or a stale container setting before making a request", async () => {
    const count = seen.length;
    for (const input of [origin.replace("https:", "http:"), origin + "/klinik", origin + "?secret=PRIVATE",
      origin + "#PRIVATE", origin.replace("https://", "https://name:PRIVATE@"), "https://127.0.0.1",
      "https://localhost", "https://localhost.", "https://foyer.localhost."]) {
      const result = await check(input);
      assert.notEqual(result.code, 0);
      assert.match(result.output, /domain HTTPS/);
      assert.ok(!result.output.includes("PRIVATE"));
    }
    for (const config of ["http://localhost:3000", origin + "/klinik"]) {
      assert.notEqual((await check(origin, { NEXT_PUBLIC_APP_URL: config })).code, 0);
    }
    assert.equal(seen.length, count);
  });
  await t.test("reports database, proxy and runtime-origin failures without following redirects", async () => {
    for (const [mode, message] of [["unready", /503/], ["html", /readiness/i],
      ["wrong-origin", /NEXT_PUBLIC_APP_URL/], ["redirect", /Midtrans/]]) {
      scenario = mode;
      const result = await check();
      assert.notEqual(result.code, 0);
      assert.match(result.output, message);
    }
    assert.ok(seen.every(([method, path]) => method === "GET" && path.startsWith("/api/")));
  });
  await t.test("requires a trusted certificate", async () => {
    scenario = "ok";
    const result = await check(origin, { NODE_EXTRA_CA_CERTS: "" });
    assert.notEqual(result.code, 0);
    assert.match(result.output, /TLS/);
  });
});
