import { createHash, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { chromium } from "playwright-core";
import { prepareLocalHttps } from "./local-https.mjs";

const host = "reservasi.nexcal.test";

// Keep the patient-facing origin stable across restarts and recovery into a new project.
export async function clinicHttps(t, directory) {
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
  const origin = "https://" + host + ":" + proxy.address().port;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await new Promise(resolve => { proxy.close(resolve); proxy.closeAllConnections(); });
    }
  });
  browser = await chromium.launch({
    ...(process.env.NEXCAL_BROWSER_EXECUTABLE ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" }),
    args: ["--no-proxy-server", "--host-resolver-rules=MAP " + host + " 127.0.0.1", "--ignore-certificate-errors-spki-list=" + pin],
  });
  return {
    origin, browser, cert, lookup,
    setUpstream(port) { upstreamPort = port; },
  };
}
