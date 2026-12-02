import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { Readable } from "node:stream";
import test from "node:test";
import { postWebhook, webhookHeaders } from "../src/lib/outbound-webhook-http";
import { publicHttpsUrl, publicLookup } from "../src/lib/public-https";

test("webhook requests authenticate their exact JSON bytes and timestamp", () => {
  const body = '{"id":"same-delivery","type":"webhook.test","booking":null}';
  const secret = "a test signing secret";
  const headers = webhookHeaders(secret, body, 1760000000);
  const signature = createHmac("sha256", secret).update("1760000000." + body).digest("hex");
  assert.equal(headers["X-NexCal-Signature"], "sha256=" + signature);
  assert.equal(headers["X-NexCal-Timestamp"], "1760000000");
  assert.notEqual(headers["X-NexCal-Signature"], webhookHeaders(secret, body + " ", 1760000000)["X-NexCal-Signature"]);
});

test("POST transport sends signed bytes once and never follows redirects or hangs", async t => {
  const secret = "test-key-that-only-exists-in-this-fixture";
  const body = '{"id":"fixture","type":"webhook.test","booking":null}';
  const endpoint = { url: "https://hooks.example.invalid/private-path", secret };
  const controller = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 5000);
    return controller.signal;
  });
  let status = 204;
  const calls = t.mock.method(https, "request", (
    url: URL, options: https.RequestOptions, onResponse: (response: Readable) => void,
  ) => {
    assert.equal(url.href, endpoint.url);
    assert.equal(options.method, "POST");
    assert.equal(options.lookup, publicLookup);
    assert.equal(options.agent, false);
    assert.equal(options.signal, controller.signal);
    const headers = options.headers as Record<string, string>;
    const timestamp = Number(headers["X-NexCal-Timestamp"]);
    assert.ok(Math.abs(timestamp - Math.floor(Date.now() / 1000)) < 5);
    assert.deepEqual(headers, webhookHeaders(secret, body, timestamp));
    const req = new EventEmitter();
    return Object.assign(req, { end(sent: string) {
      assert.equal(sent, body);
      if (!status) {
        options.signal!.addEventListener("abort", () => req.emit("error", Error("deadline")), { once: true });
        return;
      }
      const res = Object.assign(new Readable({ read() {} }), {
        statusCode: status, headers: { location: "https://redirect.example.invalid/" },
      });
      onResponse(res);
      assert.ok(res.destroyed);
    } });
  });
  for (const [code, expected] of [[204, true], [302, false], [503, false]] as const) {
    status = code;
    assert.equal(await postWebhook(endpoint, body), expected);
  }
  status = 0;
  const timedOut = postWebhook(endpoint, body);
  controller.abort();
  await assert.rejects(timedOut, /deadline/);
  assert.equal(calls.mock.callCount(), 4);
});

test("webhooks accept HTTPS endpoints and reject unsafe destination forms", () => {
  assert.equal(publicHttpsUrl("https://n8n.example.org/webhook/sample").hostname, "n8n.example.org");
  for (const url of ["http://n8n.example.org", "webcal://n8n.example.org", "https://127.0.0.1",
    "https://localhost", "https://[::1]", "https://user@hooks.example.org", "https://hooks.example.org/#part",
    "https://hooks.example.org:9090"]) assert.throws(() => publicHttpsUrl(url), Error, url);
});
