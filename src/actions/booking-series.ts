"use server";

import { format, parse } from "date-fns";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { toDatabaseDate } from "@/lib/booking-date";
import { reminderScheduledFor } from "@/lib/booking-reminder-time";
import { MAX_SERIES_WEEKS, seriesDefaults, weeklyDates } from "@/lib/booking-series";
import { CalendarFeedError } from "@/lib/calendar-feed";
import { createDeskVisit, DeskVisitError, loadDeskService, lockDeskService, prepareDeskSlots } from "@/lib/desk-visit";
import { prisma } from "@/lib/prisma";
import { normalizeReminderPhone } from "@/lib/reminder-phone";
import { isWhatsAppReminderEnabled } from "@/lib/whatsapp";

const planSchema = z.object({
  bookingId: z.string().min(1).max(128),
  serviceTypeId: z.string().min(1).max(128),
  scheduleRevision: z.number().int().nonnegative(),
  sourceVersion: z.iso.datetime(),
  firstDate: z.iso.date(),
  count: z.number().int().min(2).max(MAX_SERIES_WEEKS),
});

const confirmationSchema = planSchema.extend({
  quote: z.object({ price: z.number(), duration: z.number(), name: z.string(), providerName: z.string() }),
  selectedDates: z.array(z.iso.date()).min(1).max(MAX_SERIES_WEEKS),
  patientAgreed: z.literal(true),
  reminderConsent: z.object({
    patientAgreed: z.literal(true),
    organizationId: z.string().min(1).max(128),
    dates: z.array(z.iso.date()).min(1).max(MAX_SERIES_WEEKS),
  }).optional(),
});

const changed = "Reservasi awal sudah berubah atau tidak tersedia. Muat ulang detail reservasi.";
const checkAgain = "Jadwal berubah. Periksa jadwal lagi sebelum menyimpan.";

function failure(error: unknown) {
  const message = error instanceof DeskVisitError || error instanceof CalendarFeedError ? error.message
    : isBookingSlotConflict(error) || (error instanceof Error && "code" in error && error.code === "P2002")
      ? checkAgain : "Jadwal belum dapat diproses. Periksa daftar reservasi lalu coba lagi.";
  return { success: false, error: message } as const;
}

async function loadPlan(plan: z.infer<typeof planSchema>) {
  const actorId = (await auth())?.user?.id;
  if (!actorId) throw new DeskVisitError("Masuk kembali untuk mengatur kunjungan.");
  // The authorized desk service pins the practitioner and clinic for the source lookup.
  const service = await loadDeskService(actorId, plan.serviceTypeId);
  const where = {
    id: plan.bookingId, userId: service.userId, serviceTypeId: service.id,
    rescheduleCount: plan.scheduleRevision, updatedAt: new Date(plan.sourceVersion),
  };
  const source = await prisma.booking.findFirst({
    where: { ...where, status: { in: ["CONFIRMED", "COMPLETED"] } },
    select: { startTime: true, patientName: true, patientPhone: true },
  });
  if (!source) throw new DeskVisitError(changed);
  if (plan.firstDate < seriesDefaults(source.startTime).earliest || plan.firstDate > "9998-12-31") {
    throw new DeskVisitError("Pilih tanggal setelah hari ini dan setelah kunjungan awal.");
  }
  const dates = weeklyDates(plan.firstDate, plan.count);
  const startTime = format(source.startTime, "HH:mm");
  const { price, duration, name, providerName } = service;
  return { actorId, service, where, dates, source, startTime, quote: { price, duration, name, providerName } };
}

export async function previewBookingSeries(input: unknown) {
  const plan = planSchema.safeParse(input);
  if (!plan.success) return { success: false, error: "Periksa tanggal pertama dan jumlah minggu." } as const;
  try {
    const { service, source, dates, startTime, quote } = await loadPlan(plan.data);
    const [slots, existing, enabled] = await Promise.all([
      prepareDeskSlots(service, dates),
      prisma.booking.findMany({
        where: { seriesSourceId: plan.data.bookingId, seriesScheduledFor: { in: dates.map(toDatabaseDate) },
          user: { organizationId: service.organizationId } },
        select: { id: true, seriesScheduledFor: true, startTime: true, status: true, paymentStatus: true,
          totalPrice: true, user: { select: { name: true } }, serviceType: { select: { name: true } } },
      }),
      isWhatsAppReminderEnabled(service.organizationId),
    ]);
    // The original date prevents duplicates. The linked visit can change independently.
    const booked = new Map(existing.map(row => [row.seriesScheduledFor?.toISOString().slice(0, 10), {
      id: row.id, status: row.status, paymentStatus: row.paymentStatus, totalPrice: row.totalPrice,
      date: format(row.startTime, "yyyy-MM-dd"), time: format(row.startTime, "HH:mm"),
      providerName: row.user.name, serviceName: row.serviceType.name,
    }]));
    const days = slots.map(day => {
      const date = format(day.date, "yyyy-MM-dd");
      const visit = booked.get(date);
      if (visit) return { date, status: "booked", visit } as const;
      const available = day.slots.some(slot => slot.startTime === startTime && slot.available);
      return { date, status: available ? "available" : "busy", visit: null } as const;
    });
    const now = new Date();
    const reminders = !enabled ? null : !normalizeReminderPhone(source.patientPhone) ? "invalid-phone" : {
      organizationId: service.organizationId,
      dates: days.filter((day, i) => day.status === "available" &&
        reminderScheduledFor(parse(startTime, "HH:mm", slots[i].date)) >= now).map(day => day.date),
    };
    return { success: true, days, quote, startTime, reminders } as const;
  } catch (error) { return failure(error); }
}

export async function createBookingSeries(input: unknown) {
  const result = confirmationSchema.safeParse(input);
  if (!result.success) return { success: false, error: "Pilih tanggal dan konfirmasikan persetujuan pasien." } as const;
  const plan = result.data;
  try {
    const { actorId, service, dates, where, source, startTime, quote } = await loadPlan(plan);
    if (quote.price !== plan.quote.price || quote.duration !== plan.quote.duration ||
      quote.name !== plan.quote.name || quote.providerName !== plan.quote.providerName) {
      throw new DeskVisitError("Layanan atau biaya berubah. Periksa jadwal dan konfirmasikan kembali dengan pasien.");
    }
    const selected = dates.filter(date => plan.selectedDates.includes(format(date, "yyyy-MM-dd")));
    if (selected.length !== plan.selectedDates.length) throw new DeskVisitError(checkAgain);
    const consent = plan.reminderConsent;
    const reminders = new Set(consent?.dates);
    if (consent && (consent.organizationId !== service.organizationId || !normalizeReminderPhone(source.patientPhone) ||
      reminders.size !== consent.dates.length || consent.dates.some(date => !plan.selectedDates.includes(date)))) {
      throw new DeskVisitError("Periksa kembali tanggal dan persetujuan pengingat WhatsApp.");
    }
    const days = await prepareDeskSlots(service, selected, true);
    if (days.length !== selected.length) throw new DeskVisitError(checkAgain);
    await prisma.$transaction(async tx => {
      // Match the reminder worker's lock order before locking the practitioner and visit.
      if (consent) await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${service.organizationId} FOR SHARE`;
      await lockDeskService(tx, actorId, service);
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${where.id} FOR UPDATE`;
      const current = await tx.booking.findFirst({
        where: { ...where, ...source, status: { in: ["CONFIRMED", "COMPLETED"] } }, select: { id: true },
      });
      if (!current) throw new DeskVisitError(changed);
      // Preserve the link to the originally requested date even after an individual move.
      const duplicate = await tx.booking.findFirst({
        where: { seriesSourceId: where.id, seriesScheduledFor: { in: selected.map(toDatabaseDate) } },
        select: { id: true },
      });
      if (duplicate) throw new DeskVisitError(checkAgain);
      for (const day of days) {
        await createDeskVisit(tx, service, day, startTime,
          { patientName: source.patientName, patientPhone: source.patientPhone },
          { seriesSourceId: where.id, reminderOptIn: reminders.has(format(day.date, "yyyy-MM-dd")) });
      }
    }, { timeout: 15000 });
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    return { success: true, dates: selected.map(date => format(date, "yyyy-MM-dd")) } as const;
  } catch (error) { return failure(error); }
}
