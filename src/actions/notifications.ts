"use server";

import { z } from "zod";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { addMinutes } from "date-fns";
import { auth } from "@/lib/auth";
import { handlingMinutes, handlingState, notificationFields } from "@/lib/notification-handling";
import { pageWindow } from "@/lib/pagination";
import { prisma } from "@/lib/prisma";
import { getDeskBookingFilter } from "@/lib/rbac";
import { normalizeReminderPhone } from "@/lib/reminder-phone";

const incidentId = z.string().uuid();
const reviewFields = {
  ...notificationFields,
  booking: { select: { ...notificationFields.booking.select, patientPhone: true } },
} satisfies Prisma.WhatsAppFollowUpSelect;

// Recovery holds messages before the worker can check the destination. Keep
// the original reason and expose only the decision to the notification center.
function canVerify(row: { reason: string | null; booking: { patientPhone: string } }) {
  return row.reason !== "invalid_phone" &&
    (row.reason !== "restore_review" || !!normalizeReminderPhone(row.booking.patientPhone));
}

export async function readNotifications(options: { filter?: string; history?: boolean; page?: number; caseId?: string } = {}) {
  const [booking, session] = await Promise.all([getDeskBookingFilter(), auth()]);
  const actorId = session?.user?.id;
  if (!booking || !actorId) return null;
  const history = options.history === true;
  const filter = options.filter === "reminder" || options.filter === "message" ? options.filter : "all";
  const where: Prisma.WhatsAppFollowUpWhereInput = {
    booking, reviewedAt: history ? { not: null } : null,
    kind: filter === "reminder" ? "reminder" : filter === "message" ? { not: "reminder" } : undefined,
  };
  return prisma.$transaction(async tx => {
    const total = await tx.whatsAppFollowUp.count({ where });
    const linked = !history && options.caseId !== undefined;
    const id = linked ? incidentId.safeParse(options.caseId).data : undefined;
    const target = id ? await tx.whatsAppFollowUp.findFirst({
      where: { ...where, id }, select: { id: true, openedAt: true, booking: { select: { startTime: true } } },
    }) : null;
    let paging = pageWindow(total, options.page ?? 1);
    if (target) {
      // A coworker may have closed an earlier case since the handoff. Match the
      // queue's complete ordering in this same snapshot, including both ties.
      const { openedAt, booking: { startTime } } = target;
      const before = await tx.whatsAppFollowUp.count({ where: { ...where, OR: [
        { booking: { startTime: { lt: startTime } } },
        { booking: { startTime }, openedAt: { lt: openedAt } },
        { booking: { startTime }, openedAt, id: { lt: target.id } },
      ] } });
      paging = pageWindow(total, Math.floor(before / paging.take) + 1);
    }
    const { page, pageCount, take, skip } = paging;
    const results = await tx.whatsAppFollowUp.findMany({
      where, take, skip,
      select: {
        ...reviewFields, actorName: true, outcome: true, reviewedVisitAt: true, reviewedPractitioner: true,
        handlingEvents: { select: notificationFields.handlingEvents.select, orderBy: { id: "desc" } },
      },
      orderBy: history ? [{ reviewedAt: "desc" }, { id: "desc" }] :
        [{ booking: { startTime: "asc" } }, { openedAt: "asc" }, { id: "asc" }],
    });
    const serverNow = new Date();
    const viewer = createHash("sha256").update(actorId).digest("hex");
    const rows = results.map(row => ({
      id: row.id, kind: row.kind, reason: row.reason, canVerify: canVerify(row), ...handlingState(row, actorId, serverNow),
      events: row.handlingEvents.map(e => ({ id: String(e.id), action: e.action, actor: e.actorName, at: e.at })).reverse(),
      patient: row.booking.patientName, practitioner: row.reviewedPractitioner ?? row.booking.user.name,
      startTime: row.reviewedVisitAt ?? row.booking.startTime,
      status: row.booking.status, reviewedAt: row.reviewedAt, actor: row.actorName, outcome: row.outcome,
    }));
    return { rows, total, history, filter, page, pageCount, viewer, serverNow,
      caseId: target?.id, caseMissing: linked && !target, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

const incident = z.object({ id: incidentId, revision: z.string().length(64) });
const handling = incident.extend({ action: z.enum(["claim", "release", "takeover"]) });
const decision = incident.extend({ outcome: z.enum(["verified", "manual", "skip"]) });

export async function handleNotification(input: unknown) {
  const parsed = handling.safeParse(input);
  return parsed.success && updateNotification(parsed.data);
}

export async function reviewNotification(input: unknown) {
  const parsed = decision.safeParse(input);
  return parsed.success && updateNotification(parsed.data);
}

async function updateNotification(input: z.infer<typeof handling> | z.infer<typeof decision>) {
  const actorId = (await auth())?.user?.id;
  if (!actorId) return false;
  const { id } = input;
  return prisma.$transaction(async tx => {
    // Lock the visit before the incident, in the same order as a retry or schedule change.
    const [actor] = await tx.$queryRaw<{ name: string }[]>`
      SELECT actor.name FROM whatsapp_follow_ups f
      JOIN bookings b ON b.id = f.booking_id
      JOIN users provider ON provider.id = b.user_id
      JOIN users actor ON actor.id = ${actorId} AND actor.deactivated_at IS NULL
        AND actor.role IN ('OWNER','RECEPTIONIST') AND
        (actor.organization_id = provider.organization_id OR
         (actor.role = 'OWNER' AND actor.organization_id IS NULL AND actor.id = b.user_id))
      WHERE f.id = ${id}::uuid AND f.reviewed_at IS NULL FOR SHARE OF actor, provider, b`;
    if (!actor) return false;
    await tx.$queryRaw`SELECT id FROM whatsapp_follow_ups WHERE id = ${id}::uuid FOR UPDATE`;
    // Read the latest event after the lock. Two operators can open the same case,
    // but only the first can append a claim for that revision.
    const row = await tx.whatsAppFollowUp.findUnique({ where: { id }, select: reviewFields });
    if (!row || row.reviewedAt) return false;
    const now = new Date();
    const { handler, revision } = handlingState(row, actorId, now);
    if (revision !== input.revision) return false;
    const mine = handler?.mine && !handler.expired;
    if ("action" in input) {
      const { action } = input;
      if (action === "claim" ? !!handler : action === "takeover" ? !handler?.expired : !mine) return false;
      await tx.whatsAppHandlingEvent.create({ data: {
        followUpId: id, bookingId: row.bookingId, kind: row.kind, actorId, actorName: actor.name,
        action, at: now, expiresAt: action === "release" ? null : addMinutes(now, handlingMinutes),
      } });
      return true;
    }
    if (!mine || (input.outcome === "verified" && !canVerify(row))) return false;
    await tx.whatsAppFollowUp.update({
      where: { id },
      data: { reviewedAt: now, actorId, actorName: actor.name, outcome: input.outcome,
        reviewedVisitAt: row.booking.startTime, reviewedPractitioner: row.booking.user.name },
    });
    return true;
  });
}
