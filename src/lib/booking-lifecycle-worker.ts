import { dispatchNextBookingLifecycle } from "./booking-lifecycle-queue";

const runtime = globalThis as typeof globalThis & { nexcalLifecycleWorker?: boolean };

export function startBookingLifecycleWorker() {
  if (runtime.nexcalLifecycleWorker) return;
  runtime.nexcalLifecycleWorker = true;
  let stopped = false;
  let timer: NodeJS.Timeout;
  async function tick() {
    let processed = 0;
    try {
      while (!stopped && processed < 10 && await dispatchNextBookingLifecycle()) processed++;
    } catch {
      console.error("[Booking] Lifecycle queue unavailable. Retrying on the next poll.");
    }
    if (!stopped) timer = setTimeout(tick, processed === 10 ? 100 : 5_000).unref();
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
  }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  timer = setTimeout(tick, 1000).unref();
}
