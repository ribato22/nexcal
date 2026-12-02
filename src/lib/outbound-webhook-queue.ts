import type { Prisma, WebhookDelivery } from "@prisma/client";
import { prisma } from "./prisma";
import { postWebhook } from "./outbound-webhook-http";

const retryMinutes = [1, 5, 30, 120];
const maxAttempts = retryMinutes.length + 1;

type ClaimedDelivery = Pick<WebhookDelivery, "id" | "booking" | "occurredAt" | "attempts" | "eventType"> &
  { url: string; secret: string };

/** The lease exceeds the HTTPS deadline. Its attempt number fences off a delayed worker. */
export async function dispatchNextWebhook(send = postWebhook): Promise<boolean> {
  const [job] = await prisma.$queryRaw<ClaimedDelivery[]>`
    WITH candidate AS (
      SELECT d.id FROM webhook_deliveries d
       WHERE d.state = 'pending' AND d.attempts < ${maxAttempts}
         AND d.next_attempt_at <= CURRENT_TIMESTAMP
         AND NOT EXISTS (
           SELECT 1 FROM webhook_deliveries older
            WHERE older.endpoint_id = d.endpoint_id AND older.booking_id = d.booking_id
              AND older.sequence < d.sequence AND older.state = 'pending'
         )
       ORDER BY d.next_attempt_at, d.sequence LIMIT 1
       FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE webhook_deliveries AS d
       SET attempts = d.attempts + 1, next_attempt_at = CURRENT_TIMESTAMP + INTERVAL '1 minute'
      FROM candidate c, outbound_webhooks e
     WHERE d.id = c.id AND e.id = d.endpoint_id
     RETURNING d.id, d.event_type AS "eventType", d.booking, d.occurred_at AS "occurredAt",
               d.attempts, e.url, e.secret
  `;
  if (!job) return false;

  const body = JSON.stringify({ id: job.id, type: job.eventType, occurredAt: job.occurredAt, booking: job.booking });
  let ok = false;
  try {
    ok = await send(job, body);
  } catch {
    // The response, URL and signing key may be confidential. Record only the outcome.
  }
  const update: Prisma.WebhookDeliveryUpdateManyMutationInput = {};
  if (ok) update.state = "delivered";
  else if (job.attempts >= maxAttempts) update.state = "failed";
  else update.nextAttemptAt = new Date(Date.now() + retryMinutes[job.attempts - 1] * 60_000);
  await prisma.webhookDelivery.updateMany({
    where: { id: job.id, state: "pending", attempts: job.attempts }, data: update,
  });
  return true;
}

export async function cleanWebhookQueue() {
  // A process may have died during its last attempt. Release later events for the same booking.
  await prisma.webhookDelivery.updateMany({
    where: { state: "pending", attempts: { gte: maxAttempts }, nextAttemptAt: { lte: new Date() } },
    data: { state: "failed" },
  });
  await prisma.webhookDelivery.deleteMany({
    where: { state: { in: ["delivered", "failed"] }, occurredAt: { lt: new Date(Date.now() - 30 * 86400_000) } },
  });
}
