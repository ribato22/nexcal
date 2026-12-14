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

const unavailable = "Data antrean sudah berubah atau tidak tersedia. Perbarui daftar tunggu.";
const priority = [{ createdAt: "asc" }, { id: "asc" }] satisfies Prisma.WaitlistEntryOrderByWithRelationInput[];
const pageSize = 20;
type EntryState = "expired" | "inactive" | "unknown" | "available" | "waiting" | "queued";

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
  const [total, services] = await Promise.all([
    prisma.waitlistEntry.count({ where }),
    prisma.serviceType.findMany({
      where: { isActive: true, isVirtual: false, user: { organizationId, deactivatedAt: null, role: { not: "RECEPTIONIST" } } },
      select: { id: true, name: true, user: { select: { name: true } } },
      orderBy: [{ user: { name: "asc" } }, { name: "asc" }],
    }),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Number.isSafeInteger(page) ? Math.max(1, Math.min(pageCount, page)) : 1;
  const rows = await prisma.waitlistEntry.findMany({
    where, orderBy: [{ startTime: past ? "desc" : "asc" }, ...priority], skip: (current - 1) * pageSize, take: pageSize,
    select: {
      id: true, patientName: true, patientPhone: true, startTime: true, createdAt: true,
      serviceType: { select: { id: true, name: true, price: true, duration: true, userId: true, user: { select: { name: true } } } },
    },
  });
  // The first person waiting for a given appointment may be on a previous page.
  const first = past || !rows.length ? [] : await prisma.waitlistEntry.findMany({
    where: { organizationId, OR: rows.map(row => ({ serviceTypeId: row.serviceType.id, startTime: row.startTime })) },
    orderBy: priority, distinct: ["serviceTypeId", "startTime"], select: { id: true },
  });
  const schedules = new Map<string, ReturnType<typeof timetable>>();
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
    return {
      id: row.id, patientName: row.patientName, patientPhone: row.patientPhone,
      serviceName: service.name, price: service.price, duration: service.duration,
      providerName: service.user.name, providerId: service.userId,
      date: format(row.startTime, "EEE, d MMM yyyy", { locale: id }), time: format(row.startTime, "HH:mm"),
      joined: format(row.createdAt, "d MMM, HH:mm", { locale: id }), state: await state(),
    };
  }));
  return { entries, services, today: format(now, "yyyy-MM-dd"), total, page: current, pageCount, past };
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

const confirmation = z.object({
  entryId: z.string().min(1), patientAgreed: z.boolean(),
  expectedServiceName: z.string(), expectedProviderName: z.string(),
  expectedPrice: z.int().nonnegative(), expectedDuration: z.int().positive(), expectedProviderId: z.string().min(1),
});

export async function bookFromWaitlist(input: z.input<typeof confirmation>) {
  try {
    const actor = await operator();
    const result = confirmation.safeParse(input);
    if (!actor || !result.success) throw new WaitlistError(unavailable);
    const choice = result.data;
    if (!choice.patientAgreed) throw new WaitlistError("Minta persetujuan pasien terlebih dahulu.");
    const entry = await prisma.waitlistEntry.findFirst({
      where: { ...scope(actor.organizationId), id: choice.entryId, startTime: { gt: new Date() } },
    });
    if (!entry) throw new WaitlistError(unavailable);
    const service = await loadDeskService(actor.id, entry.serviceTypeId);
    if (service.organizationId !== actor.organizationId || service.price !== choice.expectedPrice ||
        service.name !== choice.expectedServiceName || service.providerName !== choice.expectedProviderName ||
        service.duration !== choice.expectedDuration || service.userId !== choice.expectedProviderId) {
      throw new WaitlistError("Rincian layanan berubah. Perbarui daftar dan minta persetujuan kembali.");
    }
    const [day] = await prepareDeskSlots(service, [startOfDay(entry.startTime)], true);
    await prisma.$transaction(async tx => {
      await lockDeskService(tx, actor.id, service);
      const head = await tx.waitlistEntry.findFirst({
        where: { organizationId: actor.organizationId, serviceTypeId: service.id, startTime: entry.startTime },
        orderBy: priority, select: { id: true },
      });
      if (head?.id !== entry.id) throw new WaitlistError(unavailable);
      // Claim the entry atomically. If allocation fails, the transaction restores its place.
      const claimed = await tx.waitlistEntry.deleteMany({ where: { id: entry.id, organizationId: actor.organizationId } });
      if (claimed.count !== 1) throw new WaitlistError(unavailable);
      await createDeskVisit(tx, service, day, format(entry.startTime, "HH:mm"), {
        patientName: entry.patientName, patientPhone: entry.patientPhone,
      });
    });
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    return { success: true as const };
  } catch (error) { return failure(error); }
}

export async function removeFromWaitlist(entryId: string) {
  try {
    const actor = await operator();
    if (!actor || typeof entryId !== "string") throw new WaitlistError(unavailable);
    await prisma.$transaction(async tx => {
      const current = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM users WHERE id = ${actor.id} AND organization_id = ${actor.organizationId}
          AND deactivated_at IS NULL AND role IN ('RECEPTIONIST', 'OWNER') FOR SHARE`;
      if (!current.length) throw new WaitlistError(unavailable);
      const removed = await tx.waitlistEntry.deleteMany({ where: { id: entryId, ...scope(actor.organizationId) } });
      if (removed.count !== 1) throw new WaitlistError(unavailable);
    });
    return { success: true as const };
  } catch (error) { return failure(error); }
}
