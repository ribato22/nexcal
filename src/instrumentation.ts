export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build" &&
      process.env.NEXCAL_WEBHOOK_DELIVERY_DISABLED !== "true") {
    const { startWebhookWorker } = await import("./lib/outbound-webhook-worker");
    startWebhookWorker();
  }
}
