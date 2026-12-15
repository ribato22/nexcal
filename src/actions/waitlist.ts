"use server";

import type { Prisma } from "@prisma/client";
import { format, parse, startOfDay } from "date-fns";
import { id } from "date-fns/locale";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { CalendarFeedError } from "@/lib/calendar-feed";
import { createDeskVisit, DeskVisitError, loadDeskService, lockDeskService, prepareDeskSlots } from "@/lib/desk-visit";
import { prisma } from "@/lib/prisma";
import { enrollWaitlist, waitlistDay, WaitlistError } from "@/lib/waitlist";
import { readProviderSlots } from "@/lib/provider-slots";
import { activeHandler, changed, conflictingContact, contactFields, contactHistory, priority, readHandlers, saveEvent, waitlistPageSize as pageSize } from "@/lib/waitlist-contact";

const unavailable = "Data antrean sudah berubah atau tidak tersedia. Perbarui daftar tunggu.";
type EntryState = "expired" | "inactive" | "unknown" | "available" | "waiting" | "queued" | "overlap";

async function operator() {
  const actorId = (await auth())?.user?.id;
  if (!actorId) return null;
  const actor = await prisma.user.findFirst({
    where: { id: actorId, role: { in: ["OWNER", "RECEPTIONIST"] }, deactivatedAt: null },
    select: { id: true, organizationId: true },
  });
  return actor?.organizationId ? { id: actor.id, organizationId: actor.organizationId } : null;
}

function scope(organizationId: string) {
  return { organizationId, serviceType: { user: { organizationId } } };
}

function failure(error: unknown) {
  const safe = error instanceof CalendarFeedError || error instanceof DeskVisitError || error instanceof WaitlistError;
  return { success: false as const, error: safe ? error.message : isBookingSlotConflict(error)
    ? "Jam ini sudah terisi. Perbarui daftar tunggu." : "Daftar tunggu belum dapat diperbarui. Coba lagi." };
}

async function timetable(actorId: string, serviceTypeId: string, date: Date) {
  const service = await loadDeskService(actorId, serviceTypeId);
  const [day] = await prepareDeskSlots(service, [date]);
  return day.slots;
}

export async function readWaitlist(page = 1, past = false) {
  const actor = await operator();
  if (!actor) return null;
  const { organizationId, id: actorId } = actor;
  const now = new Date();
  const where = { ...scope(organizationId), startTime: past ? { lte: now } : { gt: now } };
  const [total, services, history] = await Promise.all([
    prisma.waitlistEntry.count({ where }),
    prisma.serviceType.findMany({
      where: { isActive: true, isVirtual: false, user: { organizationId, deactivatedAt: null, role: { not: "RECEPTIONIST" } } },
      select: { id: true, name: true, user: { select: { name: true } } },
      orderBy: [{ user: { name: "asc" } }, { name: "asc" }],
    }),
    contactHistory(prisma, organizationId),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Number.isSafeInteger(page) ? Math.max(1, Math.min(pageCount, page)) : 1;
  const rows = await prisma.waitlistEntry.findMany({
    where, orderBy: [{ startTime: past ? "desc" : "asc" }, ...priority], skip: (current - 1) * pageSize, take: pageSize,
    select: {
      id: true, patientName: true, patientPhone: true, startTime: true, createdAt: true, lastEventId: true, ...contactFields,
      serviceType: { select: { id: true, name: true, price: true, duration: true, bufferTime: true, userId: true, user: { select: { name: true } } } },
    },
  });
  // The first person waiting for a given appointment may be on a previous page.
  const first = past || !rows.length ? [] : await prisma.waitlistEntry.findMany({
    where: { organizationId, OR: rows.map(row => ({ serviceTypeId: row.serviceType.id, startTime: row.startTime })) },
    orderBy: priority, distinct: ["serviceTypeId", "startTime"], select: { id: true },
  });
  const schedules = new Map<string, ReturnType<typeof timetable>>();
  const handlers = await readHandlers(prisma, organizationId, [...new Set(rows.map(r => r.serviceType.userId))], now);
  const entries = await Promise.all(rows.map(async row => {
    const service = row.serviceType;
    async function state(): Promise<EntryState> {
      if (past) return "expired";
      if (!services.some(s => s.id === service.id)) return "inactive";
      const date = startOfDay(row.startTime);
      const key = service.id + ":" + +date;
      try {
        const slots = schedules.get(key) ?? timetable(actorId, service.id, date);
        schedules.set(key, slots);
        const slot = (await slots).find(s => s.startTime === format(row.startTime, "HH:mm"));
        if (!slot) return "inactive";
        if (!slot.available) return "waiting";
        return first.some(head => head.id === row.id) ? "available" : "queued";
      } catch { return "unknown"; }
    }
    const status = await state();
    const own = activeHandler(row, organizationId, new Date());
    const overlap = conflictingContact(handlers, row);
    const handler = own ?? overlap?.handler;
    const mine = !!own && own.actorId === actorId;
    const contact = handler ? { mine, otherEntry: !own && !!overlap, agent: handler.agent, started: handler.started,
      until: handler.until, expiresAt: handler.expiresAt, waiting: handler.waiting } : null;
    return {
      id: row.id, patientName: row.patientName,
      patientPhone: "•••• " + row.patientPhone.slice(-4),
      contact, revision: row.lastEventId, takeover: !contact && !!row.lastEvent?.expiresAt,
      serviceName: service.name, price: service.price, duration: service.duration,
      providerName: service.user.name, providerId: service.userId,
      date: format(row.startTime, "EEE, d MMM yyyy", { locale: id }), time: format(row.startTime, "HH:mm"),
      joined: format(row.createdAt, "d MMM, HH:mm", { locale: id }),
      state: own && overlap && status === "available" ? "overlap" as const : status,
    };
  }));
  return { entries, services, history, serverNow: Date.now(), today: format(now, "yyyy-MM-dd"), total, page: current, pageCount, past };
}

export async function waitlistTimes(serviceTypeId: string, date: string) {
  try {
    const actor = await operator();
    if (!actor || typeof serviceTypeId !== "string" || typeof date !== "string") throw new WaitlistError(unavailable);
    const day = waitlistDay(date);
    const slots = await timetable(actor.id, serviceTypeId, day);
    const times = slots.filter(slot => !slot.available && parse(slot.startTime, "HH:mm", day) > new Date())
      .map(slot => slot.startTime);
    return { success: true as const, times: [...new Set(times)].sort() };
  } catch (error) { return failure(error); }
}

export async function addToWaitlist(input: {
  serviceTypeId: string; date: string; startTime: string; patientName: string; patientPhone: string;
}) {
  try {
    const actor = await operator();
    if (!actor || typeof input?.serviceTypeId !== "string" || typeof input.date !== "string") throw new WaitlistError(unavailable);
    const service = await loadDeskService(actor.id, input.serviceTypeId);
    const [day] = await prepareDeskSlots(service, [waitlistDay(input.date)], true);
    await prisma.$transaction(async tx => {
      await lockDeskService(tx, actor.id, service);
      await enrollWaitlist(tx, service, day.busy, input);
    });
    return { success: true as const };
  } catch (error) {
    if ((error as { code?: string })?.code === "P2002") {
      return failure(new WaitlistError("Nomor ini sudah masuk daftar tunggu untuk jam tersebut."));
    }
    return failure(error);
  }
}

const selection = z.object({ entryId: z.string().min(1), revision: z.string().min(1).nullable() });
const contactAction = selection.extend({ action: z.enum(["claim", "wait", "release", "decline"]) });
const confirmation = selection.extend({
  patientAgreed: z.boolean(), expectedServiceName: z.string(), expectedProviderName: z.string(),
  expectedPrice: z.int().nonnegative(), expectedDuration: z.int().positive(), expectedProviderId: z.string().min(1),
});
type Selection = z.infer<typeof selection>;
type Actor = NonNullable<Awaited<ReturnType<typeof operator>>>;

async function currentEntry(tx: Prisma.TransactionClient, actor: Actor, choice: Selection) {
  const row = await tx.waitlistEntry.findFirst({
    where: { ...scope(actor.organizationId), id: choice.entryId, lastEventId: choice.revision },
    include: { ...contactFields, serviceType: { select: { userId: true, name: true, duration: true, bufferTime: true } } },
  });
  if (!row) throw new WaitlistError(changed);
  return row;
}

// Recheck the queue, current handler and physical slot under the same provider
// lock as public bookings. Only a confirmed booking changes calendar capacity.
async function handleOpening(actor: Actor, choice: Selection, action: "claim" | "wait" | "book" | "call", quote?: z.infer<typeof confirmation>) {
  const original = await currentEntry(prisma, actor, choice);
  const service = await loadDeskService(actor.id, original.serviceTypeId);
  if (service.organizationId !== actor.organizationId) throw new WaitlistError(unavailable);
  if (quote && (service.price !== quote.expectedPrice || service.name !== quote.expectedServiceName ||
      service.providerName !== quote.expectedProviderName || service.duration !== quote.expectedDuration ||
      service.userId !== quote.expectedProviderId)) {
    throw new WaitlistError("Rincian layanan berubah. Perbarui daftar dan minta persetujuan kembali.");
  }
  const [day] = await prepareDeskSlots(service, [startOfDay(original.startTime)], true);
  return prisma.$transaction(async tx => {
    await lockDeskService(tx, actor.id, service);
    const entry = await currentEntry(tx, actor, choice);
    const head = await tx.waitlistEntry.findFirst({
      where: { organizationId: actor.organizationId, serviceTypeId: service.id, startTime: entry.startTime },
      orderBy: priority, select: { id: true },
    });
    if (entry.serviceTypeId !== service.id || +entry.startTime !== +original.startTime || head?.id !== entry.id) {
      throw new WaitlistError(unavailable);
    }
    const now = new Date();
    const owner = activeHandler(entry, actor.organizationId, now);
    if (action === "claim" ? !!owner : owner?.actorId !== actor.id) {
      throw new WaitlistError(changed);
    }
    const active = await readHandlers(tx, actor.organizationId, [service.userId], now);
    if (conflictingContact(active, entry)) {
      throw new WaitlistError("Jam ini bertumpang tindih dengan penanganan lain. Perbarui daftar tunggu.");
    }
    const time = format(entry.startTime, "HH:mm");
    if (action === "book") {
      await createDeskVisit(tx, service, day, time, { patientName: entry.patientName, patientPhone: entry.patientPhone });
      await saveEvent(tx, actor.id, entry, "BOOKED", now);
      return;
    }
    const slots = await readProviderSlots(day.date, service, day.busy, tx);
    if (entry.startTime <= now || !slots.some(slot => slot.startTime === time && slot.available)) {
      throw new WaitlistError("Jam ini sudah terisi atau tidak tersedia. Periksa jadwal terbaru.");
    }
    if (action === "call") return entry.patientPhone;
    if (action === "wait" && owner?.waiting) throw new WaitlistError(changed);
    await saveEvent(tx, actor.id, entry,
      action === "wait" ? "WAITING" : entry.lastEvent?.expiresAt ? "TAKEN_OVER" : "CLAIMED", now);
  });
}

// Releasing or removing a request must still work when a service becomes
// inactive, an external feed fails or another patient takes the opening.
async function finishContact(actor: Actor, choice: Selection, action: "release" | "decline" | "remove") {
  await prisma.$transaction(async tx => {
    const current = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM users WHERE id = ${actor.id} AND organization_id = ${actor.organizationId}
        AND deactivated_at IS NULL AND role IN ('RECEPTIONIST', 'OWNER') FOR SHARE`;
    if (!current.length) throw new WaitlistError(unavailable);
    const entry = await currentEntry(tx, actor, choice);
    const now = new Date();
    const owner = activeHandler(entry, actor.organizationId, now);
    if (action === "remove" ? !!owner : owner?.actorId !== actor.id) throw new WaitlistError(changed);
    await saveEvent(tx, actor.id, entry, action === "release" ? "RELEASED" : action === "decline" ? "DECLINED" : "REMOVED", now);
  });
}

export async function resolveWaitlistPhone(input: Selection) {
  try {
    const actor = await operator();
    const choice = selection.safeParse(input);
    if (!actor || !choice.success) throw new WaitlistError(unavailable);
    const phone = await handleOpening(actor, choice.data, "call");
    if (!phone || !/^\+[1-9]\d{7,14}$/.test(phone)) throw new WaitlistError(unavailable);
    return { success: true as const, phone };
  } catch (error) { return failure(error); }
}

export async function updateWaitlistContact(input: z.input<typeof contactAction>) {
  try {
    const actor = await operator();
    const parsed = contactAction.safeParse(input);
    if (!actor || !parsed.success) throw new WaitlistError(unavailable);
    const { action } = parsed.data;
    if (action === "claim" || action === "wait") await handleOpening(actor, parsed.data, action);
    else await finishContact(actor, parsed.data, action);
    return { success: true as const };
  } catch (error) { return failure(error); }
}

export async function bookFromWaitlist(input: z.input<typeof confirmation>) {
  try {
    const actor = await operator();
    const result = confirmation.safeParse(input);
    if (!actor || !result.success) throw new WaitlistError(unavailable);
    if (!result.data.patientAgreed) throw new WaitlistError("Minta persetujuan pasien terlebih dahulu.");
    await handleOpening(actor, result.data, "book", result.data);
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    return { success: true as const };
  } catch (error) { return failure(error); }
}

export async function removeFromWaitlist(entryId: string, revision: string | null = null) {
  try {
    const actor = await operator();
    const choice = selection.safeParse({ entryId, revision });
    if (!actor || !choice.success) throw new WaitlistError(unavailable);
    await finishContact(actor, choice.data, "remove");
    return { success: true as const };
  } catch (error) { return failure(error); }
}
