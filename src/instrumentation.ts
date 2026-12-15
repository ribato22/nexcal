export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  // Complete recovery before any worker (including expiry) can change a queue.
  const { prepareWhatsAppDelivery } = await import("./lib/whatsapp-recovery");
  await prepareWhatsAppDelivery();
  if (process.env.NEXCAL_WEBHOOK_DELIVERY_DISABLED !== "true") {
    const { startWebhookWorker } = await import("./lib/outbound-webhook-worker");
    startWebhookWorker();
  }
  if (process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED !== "true") {
    const { startDepositExpiryWorker } = await import("./lib/payment/deposit-expiry-worker");
    startDepositExpiryWorker();
    if (process.env.NEXCAL_MIDTRANS_RECONCILIATION_DISABLED !== "true") {
      const { startMidtransReconciliation } = await import("./lib/payment/midtrans-reconciliation");
      startMidtransReconciliation();
    }
    const { startBookingLifecycleWorker } = await import("./lib/booking-lifecycle-worker");
    startBookingLifecycleWorker();
    if (process.env.NEXCAL_REMINDER_DELIVERY_DISABLED !== "true") {
      const { startBookingReminderWorker } = await import("./lib/booking-reminders");
      startBookingReminderWorker();
    }
  }
}
