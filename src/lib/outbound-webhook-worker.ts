import { cleanWebhookQueue, dispatchNextWebhook } from "./outbound-webhook-queue";

const runtime = globalThis as typeof globalThis & { nexcalWebhookWorker?: boolean };

export function startWebhookWorker() {
  if (runtime.nexcalWebhookWorker) return;
  runtime.nexcalWebhookWorker = true;
  let stopped = false;
  let timer: NodeJS.Timeout;
  let nextCleanup = 0;
  async function tick() {
    let processed = 0;
    try {
      if (Date.now() >= nextCleanup) {
        await cleanWebhookQueue();
        nextCleanup = Date.now() + 60_000;
      }
      while (!stopped && processed < 10 && await dispatchNextWebhook()) processed++;
    } catch {
      console.error("[Webhook] Queue unavailable. Retrying on the next poll.");
    }
    if (!stopped) timer = setTimeout(tick, processed === 10 ? 100 : 10_000).unref();
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  timer = setTimeout(tick, 1000).unref();
}
