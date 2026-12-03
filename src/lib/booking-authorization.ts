import { Prisma } from "@prisma/client";

// An active owner can manage a booking after its practitioner has left the clinic.
export function authorizedBookingUsers(actorId: string) {
  return Prisma.sql`
    JOIN users practitioner ON practitioner.id = b.user_id
    JOIN users actor ON actor.id = ${actorId} AND actor.deactivated_at IS NULL
      AND actor.role <> 'RECEPTIONIST'
      AND (actor.id = practitioner.id OR (actor.role = 'OWNER' AND actor.organization_id = practitioner.organization_id))`;
}

export async function lockBookingForStaff(tx: Prisma.TransactionClient, bookingId: string, actorId: string, ownerOrganizationId?: string | null) {
  // A manual gateway lookup is bound to the owner and merchant who requested it.
  const ownerCheck = ownerOrganizationId === undefined ? Prisma.empty : Prisma.sql`
    AND actor.role = 'OWNER' AND actor.organization_id IS NOT DISTINCT FROM ${ownerOrganizationId}::text`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT b.id FROM bookings b ${authorizedBookingUsers(actorId)}
    WHERE b.id = ${bookingId} ${ownerCheck} FOR SHARE OF actor, practitioner FOR UPDATE OF b`;
  return rows.length === 1;
}
