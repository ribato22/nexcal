import { prisma } from "./prisma";

export async function prepareWhatsAppDelivery() {
  return prisma.$transaction(async tx => {
    // A second process waits on the unique key until quarantine commits. A
    // rollback leaves the marker absent, so no worker can skip a failed pass.
    const restored = await tx.$executeRaw`
      INSERT INTO whatsapp_delivery_guard (id) VALUES (1) ON CONFLICT DO NOTHING`;
    if (!restored) return false;
    await tx.$executeRaw`
      INSERT INTO whatsapp_restored_pending (booking_id)
      SELECT id FROM bookings WHERE status = 'PENDING' ON CONFLICT DO NOTHING`;

    // The snapshot cannot prove current consent. Disarm even visits awaiting
    // confirmation, so later schedule changes cannot recreate a stale reminder.
    // Remember prior failures across the normal opt-out trigger.
    await tx.$executeRaw`
      CREATE TEMP TABLE held_reminders ON COMMIT DROP AS
      SELECT booking_id, status, failure_reason FROM booking_reminders
      WHERE status IN ('SCHEDULED', 'SENDING', 'FAILED', 'SKIPPED')`;
    await tx.$executeRaw`
      UPDATE bookings SET whatsapp_reminder_opt_in = false
      WHERE whatsapp_reminder_opt_in AND status IN ('PENDING', 'CONFIRMED')`;
    await tx.$executeRaw`
      UPDATE booking_reminders r SET
        status = CASE WHEN h.status IN ('SCHEDULED','SENDING') THEN 'FAILED'::"ReminderStatus" ELSE h.status END,
        failure_reason = CASE WHEN h.status IN ('SCHEDULED','SENDING') THEN 'restore_review' ELSE h.failure_reason END,
        claim_id = NULL, claimed_at = NULL
      FROM held_reminders h WHERE r.booking_id = h.booking_id`;
    await tx.$executeRaw`
      UPDATE booking_lifecycle_jobs SET state = 'attention', reason = 'restore_review',
        lease_id = NULL, lease_until = NULL, sending_revision = NULL
      WHERE channel = 'whatsapp' AND state IN ('pending', 'failed') AND kind <> 'skip'`;
    return true;
  }, { timeout: 60_000 });
}
