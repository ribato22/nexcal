"use server";

import { z } from "zod";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { pageWindow } from "@/lib/pagination";
import { prisma } from "@/lib/prisma";
import { getDeskBookingFilter } from "@/lib/rbac";

const summary = {
  id: true, kind: true, reason: true, openedAt: true, reviewedAt: true, actorName: true, outcome: true,
  reviewedVisitAt: true, reviewedPractitioner: true,
  booking: { select: { patientName: true, startTime: true, status: true, rescheduleCount: true, updatedAt: true,
    user: { select: { name: true } } } },
} satisfies Prisma.WhatsAppFollowUpSelect;

function revision(row: Prisma.WhatsAppFollowUpGetPayload<{ select: typeof summary }>, actorId: string) {
  const b = row.booking;
  return createHash("sha256").update(JSON.stringify([
    actorId, row.id, row.kind, row.reason, b.rescheduleCount, +b.startTime, +b.updatedAt, b.status, b.patientName, b.user.name,
  ])).digest("hex");
}

export async function readNotifications(options: { filter?: string; history?: boolean; page?: number } = {}) {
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
    const { page, pageCount, take, skip } = pageWindow(total, options.page ?? 1);
    const results = await tx.whatsAppFollowUp.findMany({
      where, take, skip, select: summary,
      orderBy: history ? [{ reviewedAt: "desc" }, { id: "desc" }] :
        [{ booking: { startTime: "asc" } }, { openedAt: "asc" }, { id: "asc" }],
    });
    const rows = results.map(row => ({
      id: row.id, kind: row.kind, reason: row.reason, revision: revision(row, actorId),
      patient: row.booking.patientName, practitioner: row.reviewedPractitioner ?? row.booking.user.name,
      startTime: row.reviewedVisitAt ?? row.booking.startTime,
      status: row.booking.status, reviewedAt: row.reviewedAt, actor: row.actorName, outcome: row.outcome,
    }));
    return { rows, total, history, filter, page, pageCount, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

const decision = z.object({
  id: z.string().uuid(), revision: z.string().min(1).max(200),
  outcome: z.enum(["verified", "manual", "skip"]),
});

export async function reviewNotification(input: unknown) {
  const actorId = (await auth())?.user?.id;
  const parsed = decision.safeParse(input);
  if (!actorId || !parsed.success) return false;
  const { id, revision: expected, outcome } = parsed.data;
  return prisma.$transaction(async tx => {
    // Keep ownership and the displayed visit stable until this decision commits.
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
    const row = await tx.whatsAppFollowUp.findUnique({ where: { id }, select: summary });
    if (!row || row.reviewedAt || revision(row, actorId) !== expected) return false;
    const saved = await tx.whatsAppFollowUp.updateMany({
      where: { id, reviewedAt: null, reason: row.reason },
      data: { reviewedAt: new Date(), actorId, actorName: actor.name, outcome,
        reviewedVisitAt: row.booking.startTime, reviewedPractitioner: row.booking.user.name },
    });
    return saved.count === 1;
  });
}
