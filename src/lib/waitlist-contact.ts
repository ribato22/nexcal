import type { Prisma, WaitlistEventKind } from "@prisma/client";
import { addMinutes, format } from "date-fns";
import { id } from "date-fns/locale";
import { WaitlistError } from "./waitlist";

export const contactMinutes = 15;
export const waitlistPageSize = 20;
export const changed = "Penanganan antrean sudah berubah. Perbarui daftar sebelum melanjutkan.";
export const priority = [{ createdAt: "asc" }, { id: "asc" }] satisfies Prisma.WaitlistEntryOrderByWithRelationInput[];
const labels: Record<WaitlistEventKind, string> = {
  CLAIMED: "Mulai menghubungi", TAKEN_OVER: "Mengambil alih", WAITING: "Menunggu jawaban",
  RELEASED: "Penanganan dilepas", DECLINED: "Pasien menolak", BOOKED: "Setuju · Reservasi dibuat",
  REMOVED: "Keluar dari antrean",
};
export const contactFields = {
  lastEvent: { select: {
    entryId: true, organizationId: true, actorId: true, createdAt: true, expiresAt: true, kind: true,
    actor: { select: { name: true, role: true, organizationId: true, deactivatedAt: true } },
  } },
} satisfies Prisma.WaitlistEntrySelect;

type ContactRow = Prisma.WaitlistEntryGetPayload<{ select: typeof contactFields & { id: true } }>;
type Slot = { startTime: Date; serviceType: { userId: string; duration: number; bufferTime: number } };
type Tx = Prisma.TransactionClient;

export function activeHandler(row: ContactRow, org: string, now: Date) {
  const event = row.lastEvent;
  const agent = event?.actor;
  if (!event?.expiresAt || event.expiresAt <= now || event.entryId !== row.id || event.organizationId !== org ||
      !agent || agent.organizationId !== org || agent.deactivatedAt || !["OWNER", "RECEPTIONIST"].includes(agent.role)) return null;
  return { agent: agent.name, actorId: event.actorId, waiting: event.kind === "WAITING",
    started: format(event.createdAt, "HH:mm"), until: format(event.expiresAt, "HH:mm"), expiresAt: +event.expiresAt };
}

// Coordinate the operator, never reserve capacity in the public calendar.
export async function readHandlers(db: Tx, organizationId: string, providers: string[], now: Date) {
  if (!providers.length) return [];
  const rows = await db.waitlistEntry.findMany({
    where: { organizationId, serviceType: { userId: { in: providers } }, lastEvent: { expiresAt: { gt: now } } },
    select: { id: true, startTime: true, ...contactFields,
      serviceType: { select: { userId: true, duration: true, bufferTime: true } } },
  });
  return rows.flatMap(row => {
    const handler = activeHandler(row, organizationId, now);
    return handler ? [{ ...row, handler }] : [];
  });
}

function end(slot: Slot) {
  return addMinutes(slot.startTime, slot.serviceType.duration + slot.serviceType.bufferTime);
}

export function conflictingContact(handlers: Awaited<ReturnType<typeof readHandlers>>, slot: Slot & { id: string }) {
  return handlers.find(other => other.id !== slot.id && other.serviceType.userId === slot.serviceType.userId &&
    other.startTime < end(slot) && slot.startTime < end(other));
}

export async function contactHistory(db: Tx, organizationId: string) {
  const events = await db.waitlistEvent.findMany({
    where: { organizationId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20,
    select: { id: true, kind: true, createdAt: true, startTime: true, serviceName: true,
      actor: { select: { name: true, organizationId: true } } },
  });
  return events.map(e => ({ id: e.id, agent: e.actor?.organizationId === organizationId ? e.actor.name : "Petugas",
    label: labels[e.kind], serviceName: e.serviceName,
    when: format(e.createdAt, "d MMM, HH:mm", { locale: id }), slot: format(e.startTime, "d MMM, HH:mm", { locale: id }) }));
}

export async function saveEvent(tx: Tx, actorId: string, entry: {
  id: string; lastEventId: string | null; organizationId: string; startTime: Date; serviceType: { name: string };
}, kind: WaitlistEventKind, now: Date) {
  const active = kind === "CLAIMED" || kind === "TAKEN_OVER" || kind === "WAITING";
  const event = await tx.waitlistEvent.create({
    data: { kind, actorId, organizationId: entry.organizationId, entryId: entry.id, createdAt: now,
      startTime: entry.startTime, serviceName: entry.serviceType.name, expiresAt: active ? addMinutes(now, contactMinutes) : null },
    select: { id: true },
  });
  // Retain the latest event ID even on release. A stale tab must not regain ownership.
  const where = { id: entry.id, organizationId: entry.organizationId, lastEventId: entry.lastEventId };
  const result = active || kind === "RELEASED"
    ? await tx.waitlistEntry.updateMany({ where, data: { lastEventId: event.id } })
    : await tx.waitlistEntry.deleteMany({ where });
  if (result.count !== 1) throw new WaitlistError(changed);
}
