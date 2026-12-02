import { createHmac } from "node:crypto";
import { request } from "node:https";
import { publicHttpsUrl, publicLookup } from "./public-https";

export function webhookHeaders(secret: string, body: string, timestamp: number) {
  const signature = createHmac("sha256", secret).update(String(timestamp)).update(".").update(body).digest("hex");
  return {
    "Content-Type": "application/json",
    "X-NexCal-Timestamp": String(timestamp),
    "X-NexCal-Signature": "sha256=" + signature,
  };
}

export async function postWebhook(endpoint: { url: string; secret: string }, body: string): Promise<boolean> {
  const url = publicHttpsUrl(endpoint.url);
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: "POST", lookup: publicLookup, agent: false, signal: AbortSignal.timeout(5000),
      headers: webhookHeaders(endpoint.secret, body, Math.floor(Date.now() / 1000)),
    }, (response) => {
      const code = response.statusCode ?? 0;
      response.destroy();
      resolve(code >= 200 && code < 300);
    });
    req.on("error", reject);
    req.end(body);
  });
}
