"use server";

import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { addDays, addMinutes, differenceInCalendarDays, format, parseISO } from "date-fns";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { toDatabaseDate } from "@/lib/booking-date";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { DeskVisitError, loadDeskService, lockDeskService, type DeskService } from "@/lib/desk-visit";
import { totalReceived } from "@/lib/payment/receipts";
import { prisma } from "@/lib/prisma";
import { readProviderSlots } from "@/lib/provider-slots";
import type { SeriesPlan, SeriesProposal, SeriesVisit } from "@/lib/series-management";
import type { ExistingBooking } from "@/lib/slots";

const key = z.string().min(1).max(128);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const scopeSchema = z.object({ sourceId: key, bookingId: key });
const previewSchema = scopeSchema.extend({
  version: z.string().length(64),
  action: z.enum(["MOVE", "CANCEL"]),
  firstDate: z.iso.date().optional(),
  time: clock.optional(),
});
const saveSchema = previewSchema.extend({
  patientAgreed: z.literal(true),
  choices: z.array(z.object({ id: key, time: clock.nullable() })),
  reason: z.string().trim().max(500).optional(),
});
type Scope = z.infer<typeof scopeSchema>;
type Change = z.infer<typeof previewSchema>;
type Save = z.infer<typeof saveSchema>;

class SeriesChanged extends Error {}
const changed = "Jadwal berubah. Belum ada perubahan tersimpan.";
const invalid = "Periksa pilihan kunjungan, jam, dan persetujuan pasien.";
function failure(error: unknown) {
  const stale = error instanceof SeriesChanged || isBookingSlotConflict(error);
  const message = stale ? changed :
    error instanceof DeskVisitError || error instanceof CalendarFeedError ? error.message :
    "Seri belum dapat diperiksa. Periksa lagi sebelum melanjutkan.";
  return { success: false, error: message, stale } as const;
}

async function authorize({ sourceId }: Scope) {
  const actorId = (await auth())?.user?.id;
  if (!actorId) throw new DeskVisitError("Masuk kembali untuk mengelola seri.");
  const source = await prisma.booking.findFirst({
    where: { id: sourceId, user: { organization: { members: { some: {
      id: actorId, role: { in: ["OWNER", "RECEPTIONIST"] }, deactivatedAt: null,
    } } } } },
    select: { serviceTypeId: true },
  });
  if (!source) throw new DeskVisitError("Seri tidak tersedia untuk akun ini.");
  return loadDeskService(actorId, source.serviceTypeId);
}

const receipts = {
  orderBy: { id: "asc" },
  select: { id: true, amount: true, refunds: { orderBy: { id: "asc" }, select: { id: true, amount: true } } },
} satisfies Prisma.PaymentReceiptFindManyArgs;

// Build the same snapshot for all start choices. Never accept visit membership, prices,
// eligibility, or a provider from the browser. Calendar URLs and contact data stay here.
async function readSeries(db: Prisma.TransactionClient, service: DeskService, scope: Scope, expected?: string) {
  const { sourceId, bookingId } = scope;
  const org = { organizationId: service.organizationId };
  const source = await db.booking.findFirst({
    where: { id: sourceId, userId: service.userId, serviceTypeId: service.id, user: org },
    select: {
      id: true, startTime: true, patientName: true, patientPhone: true, status: true,
      rescheduleCount: true, totalPrice: true, paymentStatus: true, receipts,
      seriesVisits: {
        where: { status: "CONFIRMED", startTime: { gt: new Date() }, user: org },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
        select: {
          id: true, userId: true, serviceTypeId: true, seriesScheduledFor: true, patientName: true, patientPhone: true,
          startTime: true, endTime: true, rescheduleCount: true, updatedAt: true, totalPrice: true,
          paymentStatus: true, legacyPaymentReview: true, midtransReviewReason: true, paymentGateway: true,
          paymentDueAt: true, paymentExpiredAt: true, paymentRefId: true, receipts,
          user: { select: { name: true, deactivatedAt: true } }, serviceType: { select: { name: true } },
        },
      },
    },
  });
  if (!source || !source.seriesVisits.some(row => row.id === bookingId)) throw new SeriesChanged();
  const version = createHash("sha256").update(JSON.stringify([service, source])).digest("hex");
  if (expected && expected !== version) throw new SeriesChanged();

  const visits = source.seriesVisits.map((row): SeriesVisit => {
    if (!row.seriesScheduledFor || row.patientPhone !== source.patientPhone || row.patientName !== source.patientName) {
      throw new DeskVisitError("Data seri tidak cocok. Periksa setiap reservasi secara terpisah.");
    }
    let excluded = null;
    if (row.userId !== service.userId || row.serviceTypeId !== service.id) {
      excluded = "Praktisi atau layanan berbeda.";
    } else if (row.legacyPaymentReview || row.midtransReviewReason || row.paymentStatus === "REVIEW") {
      excluded = "Pembayaran sedang ditinjau.";
    } else if (row.receipts.length || (row.paymentStatus !== "UNPAID" &&
      !(row.totalPrice === 0 && row.paymentStatus === "PAID"))) {
      excluded = "Sudah ada pembayaran atau pengembalian.";
    } else if (row.paymentGateway || row.paymentRefId || row.paymentDueAt || row.paymentExpiredAt) {
      excluded = "Periksa status pembayaran terlebih dahulu.";
    } else if (+addMinutes(row.startTime, service.duration) !== +row.endTime) {
      excluded = "Durasi layanan berubah.";
    }
    return {
      id: row.id, date: format(row.startTime, "yyyy-MM-dd"), time: format(row.startTime, "HH:mm"),
      originalDate: row.seriesScheduledFor.toISOString().slice(0, 10), price: row.totalPrice, excluded,
      providerName: row.user.name, serviceName: row.serviceType.name, canReschedule: !row.user.deactivatedAt,
    };
  });
  const paid = totalReceived(source.receipts) - totalReceived(source.receipts.flatMap(r => r.refunds));
  const plan: SeriesPlan = {
    version, visits, patientName: source.patientName, providerName: service.providerName, serviceName: service.name,
    source: {
      paid, date: format(source.startTime, "yyyy-MM-dd"), receiptCount: source.receipts.length,
      settled: source.totalPrice > 0 && source.paymentStatus === "PAID" && source.totalPrice === paid,
    },
  };
  return { plan, originals: source.seriesVisits };
}

export async function getSeriesPlan(input: unknown) {
  const parsed = scopeSchema.safeParse(input);
  if (!parsed.success) return failure(new DeskVisitError(invalid));
  try {
    const service = await authorize(parsed.data);
    const { plan } = await readSeries(prisma, service, parsed.data);
    return { success: true, plan } as const;
  } catch (error) { return failure(error); }
}

// Apply a single weekday shift to actual dates. Never reconstruct missing weeks
// or consume the original series dates used to deduplicate future scheduling.
function targets(plan: SeriesPlan, change: Change, choices?: Save["choices"]) {
  const visits = plan.visits.slice(plan.visits.findIndex(v => v.id === change.bookingId));
  const moving = change.action === "MOVE";
  const offset = moving && change.firstDate
    ? differenceInCalendarDays(parseISO(change.firstDate), parseISO(visits[0].date)) : 0;
  if (moving && (!change.firstDate || !change.time || Math.abs(offset) > 6)) {
    throw new DeskVisitError("Pilih jam dan tanggal dalam enam hari sebelum atau sesudah kunjungan pertama.");
  }
  const selected = new Map(choices?.map(c => [c.id, c.time]));
  if (choices && (selected.size !== choices.length ||
      choices.length !== (moving ? visits.filter(v => !v.excluded).length : 0))) {
    throw new DeskVisitError(invalid);
  }
  return visits.map((visit): SeriesProposal => {
    const base = { ...visit, targetDate: visit.date, targetTime: visit.time, availableTimes: [] };
    if (visit.excluded) return { ...base, status: "EXCLUDED" };
    if (!moving) return { ...base, targetTime: null, status: "CANCEL" };
    const targetTime = choices ? selected.get(visit.id) : change.time;
    if (targetTime === undefined) throw new DeskVisitError(invalid);
    const targetDate = format(addDays(parseISO(visit.date), offset), "yyyy-MM-dd");
    if (!targetTime || (targetDate === visit.date && targetTime === visit.time)) return { ...base, status: "KEEP" };
    return { ...base, targetDate, targetTime, status: "MOVE" };
  });
}

// External I/O precedes row locks. A save always fetches fresh calendar data.
async function loadCalendar(service: DeskService, rows: SeriesProposal[], fresh: boolean) {
  const dates = new Set(rows.filter(r => r.status === "MOVE").map(r => r.targetDate));
  return new Map(await Promise.all([...dates].map(async date => [
    date, await getCalendarBusyPeriods(service.calendarFeedUrl, parseISO(date), service.bufferTime, fresh),
  ] as const)));
}

function at(date: string, time: string) {
  return parseISO(date + "T" + time);
}

async function checkSlots(
  db: Prisma.TransactionClient, service: DeskService, rows: SeriesProposal[],
  calendar: Map<string, ExistingBooking[]>,
) {
  const proposed: ExistingBooking[] = [];
  for (const row of rows) {
    if (row.status !== "MOVE" || !row.targetTime) continue;
    const busy = calendar.get(row.targetDate);
    if (!busy) throw new SeriesChanged();
    // Keep all other old slots occupied until the whole move is committed.
    // A preview must not expire another patient's pending deposit.
    const slots = await readProviderSlots(parseISO(row.targetDate), service, [...busy, ...proposed],
      db, row.id, { expireHolds: false });
    row.availableTimes = [...new Set(slots.filter(slot => slot.available).map(slot => slot.startTime))].sort();
    const startTime = at(row.targetDate, row.targetTime);
    if (!row.availableTimes.includes(row.targetTime) || startTime <= new Date() ||
        format(startTime, "HH:mm") !== row.targetTime) {
      row.status = "BUSY";
    } else {
      proposed.push({ startTime, endTime: addMinutes(startTime, service.duration), bufferTime: service.bufferTime });
    }
  }
  return rows;
}

export async function previewSeriesChanges(input: unknown) {
  const parsed = previewSchema.safeParse(input);
  if (!parsed.success) return failure(new DeskVisitError(invalid));
  const request = parsed.data;
  try {
    const service = await authorize(request);
    const { plan } = await readSeries(prisma, service, request, request.version);
    const rows = targets(plan, request);
    await checkSlots(prisma, service, rows, await loadCalendar(service, rows, false));
    return { success: true, rows } as const;
  } catch (error) { return failure(error); }
}

export async function saveSeriesChanges(input: unknown) {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return failure(new DeskVisitError(invalid));
  const request = parsed.data;
  if (request.action === "CANCEL" && !request.reason) {
    return failure(new DeskVisitError("Isi alasan pembatalan."));
  }
  try {
    const service = await authorize(request);
    const { plan } = await readSeries(prisma, service, request, request.version);
    const calendar = await loadCalendar(service, targets(plan, request, request.choices), true);
    const saved = await prisma.$transaction(async tx => {
      await lockDeskService(tx, service.actorId, service);
      // Creation also locks the source. Lock existing members before rereading
      // the ledger, so new receipts, transfers and single edits invalidate consent.
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${request.sourceId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM bookings WHERE series_source_id = ${request.sourceId}
        AND status = 'CONFIRMED' ORDER BY id FOR UPDATE`;
      const current = await readSeries(tx, service, request, request.version);
      const rows = targets(current.plan, request, request.choices);
      await checkSlots(tx, service, rows, calendar);
      if (rows.some(r => r.status === "BUSY")) throw new SeriesChanged();
      const changes = rows.filter(r => r.status === "MOVE" || r.status === "CANCEL");
      if (!changes.length) throw new DeskVisitError("Pilih setidaknya satu perubahan.");
      const actor = await tx.user.findUniqueOrThrow({ where: { id: service.actorId }, select: { name: true } });
      const agreedAt = new Date();
      const batchId = randomUUID();
      const originals = new Map(current.originals.map(r => [r.id, r]));
      for (const row of changes) {
        const old = originals.get(row.id);
        if (!old || old.startTime <= agreedAt) throw new SeriesChanged();
        const start = row.targetTime ? at(row.targetDate, row.targetTime) : null;
        if (start && start <= agreedAt) throw new SeriesChanged();
        const end = start && addMinutes(start, service.duration);
        // Updating the existing booking fires the normal reminder/calendar triggers.
        // Desk moves increment both counters and preserve the patient's allowance.
        await tx.booking.update({
          where: { id: row.id },
          data: start && end ? {
            date: toDatabaseDate(start), startTime: start, endTime: end,
            rescheduleCount: { increment: 1 }, deskRescheduleCount: { increment: 1 },
          } : { status: "CANCELLED", cancelReason: request.reason, confirmationRequested: false, meetingUrl: null },
          select: { id: true },
        });
        await tx.seriesChange.create({ data: {
          batchId, bookingId: row.id, action: request.action, actorId: service.actorId, actorName: actor.name,
          fromStart: old.startTime, fromEnd: old.endTime, toStart: start, toEnd: end, agreedAt,
          reason: start ? null : request.reason,
        } });
      }
      return { rows, actorName: actor.name, changedAt: agreedAt.toISOString() };
    }, { timeout: 15000 });
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    return { success: true, ...saved } as const;
  } catch (error) { return failure(error); }
}
