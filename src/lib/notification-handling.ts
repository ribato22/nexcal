import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

export const handlingMinutes = 10;

export const notificationFields = {
  id: true, bookingId: true, kind: true, reason: true, reviewedAt: true,
  booking: { select: {
    patientName: true, startTime: true, status: true, rescheduleCount: true, updatedAt: true,
    user: { select: { id: true, name: true, organizationId: true } },
  } },
  handlingEvents: {
    orderBy: { id: "desc" }, take: 1,
    select: {
      id: true, action: true, actorId: true, actorName: true, at: true, expiresAt: true,
      actor: { select: { role: true, organizationId: true, deactivatedAt: true } },
    },
  },
} satisfies Prisma.WhatsAppFollowUpSelect;

type Incident = Prisma.WhatsAppFollowUpGetPayload<{ select: typeof notificationFields }>;

// Both notification decisions and the separate booking retry use this fence.
// Include the release event too, so returning to the same handler (or no handler)
// never restores permissions from an older tab.
export function handlingState(row: Incident, viewer: string, now: Date) {
  const b = row.booking;
  const last = row.handlingEvents[0];
  const actor = last?.actor;
  const handler = !row.reviewedAt && last?.expiresAt ? {
    name: last.actorName, mine: last.actorId === viewer, expiresAt: last.expiresAt,
    expired: last.expiresAt <= now || !actor || !!actor.deactivatedAt ||
      actor.organizationId !== b.user.organizationId || actor.role === "STAFF" ||
      (!actor.organizationId && (last.actorId !== b.user.id || actor.role !== "OWNER")),
  } : null;
  const revision = createHash("sha256").update(JSON.stringify([
    viewer, row.id, row.kind, row.reason, b.rescheduleCount, +b.startTime, +b.updatedAt, b.status, b.patientName,
    b.user.id, b.user.name, b.user.organizationId, last?.id, handler?.expired,
  ])).digest("hex");
  return { handler, revision };
}
