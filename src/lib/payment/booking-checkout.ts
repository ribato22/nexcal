import type { Prisma } from "@prisma/client";
import { addMinutes, format } from "date-fns";
import { lockBookingForStaff } from "@/lib/booking-authorization";
import { getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { prisma } from "@/lib/prisma";
import { lockProviderSchedule, readProviderSlots } from "@/lib/provider-slots";
import { activeSnapUrl } from "./checkout-link";
import { getPaymentProvider, type PaymentProvider } from "./core";
import { paymentExpiredReason } from "./deposit-hold";
import { MidtransProvider } from "./midtrans";
import { getMidtransConfig } from "./midtrans-config";
import { PaymentActionError } from "./receipts";

function providersManagedBy(ownerId: string): Prisma.UserWhereInput {
  const owner = { id: ownerId, role: "OWNER" as const, deactivatedAt: null };
  return { OR: [owner, { organization: { members: { some: owner } } }] };
}

export function ownerBookingFilter(bookingId: string, ownerId: string): Prisma.BookingWhereInput {
  return { id: bookingId, user: providersManagedBy(ownerId) };
}

export function ownerMidtransBookingFilter(bookingId: string, ownerId: string): Prisma.BookingWhereInput {
  return { ...ownerBookingFilter(bookingId, ownerId), paymentGateway: "MIDTRANS" };
}

// Mirrors checkoutOptions for paginated owner reads. Slot availability is checked under lock on recovery.
export function missingMidtransCheckoutFilter(ownerId: string, now = new Date()): Prisma.BookingWhereInput {
  return {
    paymentGateway: "MIDTRANS", paymentDueAt: { not: null }, totalPrice: { gt: 0 },
    startTime: { gt: now }, legacyPaymentReview: false, receipts: { none: {} },
    serviceType: { isActive: true },
    user: { ...providersManagedBy(ownerId), role: { not: "RECEPTIONIST" }, deactivatedAt: null },
    AND: [
      { OR: [{ paymentUrl: null }, { paymentUrl: "" }] },
      { OR: [{ paymentRefId: null }, { paymentRefId: "" }] },
    ],
    OR: [
      { status: "PENDING", paymentStatus: "UNPAID" },
      { status: "CANCELLED", paymentStatus: "FAILED", clinicCancelledAt: null, cancelReason: paymentExpiredReason, paymentDueAt: { lte: now } },
    ],
  };
}

type CheckoutBooking = Parameters<typeof activeSnapUrl>[0] & {
  startTime: Date; paymentRefId: string | null; cancelReason: string | null; clinicCancelledAt: Date | null; legacyPaymentReview: boolean;
  serviceType: { isActive: boolean }; user: { deactivatedAt: Date | null; role: string };
};

export function checkoutOptions(booking: CheckoutBooking, hasReceipts: boolean) {
  const eligible = booking.paymentGateway === "MIDTRANS" && !!booking.paymentDueAt && booking.totalPrice > 0 &&
    +booking.startTime > Date.now() && !hasReceipts && !booking.legacyPaymentReview &&
    booking.serviceType.isActive && !booking.user.deactivatedAt && booking.user.role !== "RECEPTIONIST";
  const awaitingPayment = booking.status === "PENDING" && booking.paymentStatus === "UNPAID";
  const released = booking.status === "CANCELLED" && !booking.clinicCancelledAt && booking.paymentStatus === "FAILED" &&
    booking.cancelReason === paymentExpiredReason && booking.paymentDueAt && +booking.paymentDueAt <= Date.now();
  return {
    canRetryMidtransCheckout: eligible && (awaitingPayment || !!released) && !booking.paymentUrl && !booking.paymentRefId,
    hasActiveMidtransCheckout: eligible && !!activeSnapUrl(booking, hasReceipts),
  };
}

const unavailable = "Reservasi ini tidak dapat dibuatkan tautan pembayaran.";
const slotUnavailable = "Jadwal semula sudah tidak tersedia. Tautan pembayaran tidak dibuat.";

// Both the original request and owner retries hold the same booking lock while Snap issues its token.
// A receipt, cancellation, or simultaneous retry therefore sees either the old state or the complete checkout.
export async function openBookingCheckout(bookingId: string, ownerId?: string) {
  const where = ownerId ? ownerMidtransBookingFilter(bookingId, ownerId) : { id: bookingId };
  const previous = await prisma.booking.findFirst({ where, select: {
    userId: true, startTime: true, paymentDueAt: true, serviceTypeId: true,
    user: { select: { organizationId: true, calendarFeedUrl: true } },
    serviceType: { select: { bufferTime: true } },
  } });
  if (!previous) throw new PaymentActionError(unavailable);
  // External calendars may take several seconds. Read them before locking the provider's schedule.
  const recheckSchedule = !!ownerId && !!previous.paymentDueAt && +previous.paymentDueAt <= Date.now();
  const busy = recheckSchedule
    ? await getCalendarBusyPeriods(previous.user.calendarFeedUrl, previous.startTime, previous.serviceType.bufferTime, true) : [];

  return prisma.$transaction(async tx => {
    if (ownerId) {
      await lockProviderSchedule(tx, previous.userId);
      if (!await lockBookingForStaff(tx, bookingId, ownerId, previous.user.organizationId)) throw new PaymentActionError(unavailable);
    } else {
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId} FOR UPDATE`;
    }
    await tx.$queryRaw`SELECT id FROM service_types WHERE id = ${previous.serviceTypeId} FOR SHARE`;
    const booking = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: {
      id: true, status: true, paymentStatus: true, paymentDueAt: true, paymentUrl: true, paymentRefId: true,
      paymentGateway: true, totalPrice: true, dpAmount: true, legacyPaymentReview: true, cancelReason: true, clinicCancelledAt: true,
      managementToken: true, patientName: true, patientPhone: true, startTime: true, endTime: true,
      userId: true, serviceTypeId: true, _count: { select: { receipts: true } },
      serviceType: { select: { isActive: true, name: true, duration: true, bufferTime: true, userId: true } },
      user: { select: { organizationId: true, organization: { select: { paymentHoldMinutes: true } },
        deactivatedAt: true, role: true, calendarFeedUrl: true, clinicName: true } },
    } });
    if (booking.userId !== previous.userId || booking.serviceTypeId !== previous.serviceTypeId ||
        booking.user.organizationId !== previous.user.organizationId) throw new PaymentActionError(unavailable);
    const options = checkoutOptions(booking, booking._count.receipts > 0);
    const paymentPath = `/booking/manage/${encodeURIComponent(booking.managementToken)}/pay`;
    if (options.hasActiveMidtransCheckout) return paymentPath;
    if (!options.canRetryMidtransCheckout || !booking.paymentDueAt) throw new PaymentActionError(unavailable);

    let dueAt = booking.paymentDueAt;
    const minutes = booking.user.organization?.paymentHoldMinutes ?? 30;
    if (+dueAt <= Date.now()) {
      if (!ownerId || !recheckSchedule || +booking.startTime !== +previous.startTime ||
          booking.user.calendarFeedUrl !== previous.user.calendarFeedUrl || booking.serviceType.bufferTime !== previous.serviceType.bufferTime) {
        throw new PaymentActionError("Jadwal atau batas pembayaran berubah. Muat ulang detail reservasi.");
      }
      const slots = await readProviderSlots(booking.startTime, booking.serviceType, busy, tx, bookingId);
      if (!slots.some(s => s.available && s.startTime === format(booking.startTime, "HH:mm") &&
          s.endTime === format(booking.endTime, "HH:mm"))) throw new PaymentActionError(slotUnavailable);
      dueAt = new Date(Math.min(+addMinutes(new Date(), minutes), +booking.startTime));
      // Reacquire the original slot (including the DB overlap constraint) before asking Snap to take money.
      await tx.booking.update({ where: { id: bookingId }, data: {
        status: "PENDING", paymentStatus: "UNPAID", cancelReason: null, paymentDueAt: dueAt, paymentExpiredAt: null,
      } });
    }

    const orgId = booking.user.organizationId;
    const config = await getMidtransConfig(orgId, tx);
    if (!config) throw new PaymentActionError("Periksa kunci dan mode Midtrans di pengaturan pembayaran.");
    const amount = booking.dpAmount || booking.totalPrice;
    let provider: PaymentProvider;
    if (ownerId) {
      const midtrans = new MidtransProvider(orgId, config);
      const check = await midtrans.checkStatus(bookingId, amount);
      if (check.status !== "NOT_FOUND") {
        throw new PaymentActionError("Tautan belum dibuat. Gunakan Cek status Midtrans untuk memeriksa pesanan ini.");
      }
      provider = midtrans;
    } else {
      provider = getPaymentProvider(orgId, undefined, config);
    }
    const result = await provider.createTransaction({ bookingId, amount, customerName: booking.patientName,
      customerPhone: booking.patientPhone, serviceName: booking.serviceType.name, merchantName: booking.user.clinicName ?? undefined,
      hold: { minutes, dueAt } });
    const snapUrl = activeSnapUrl({ ...booking, status: "PENDING", paymentStatus: "UNPAID",
      paymentDueAt: dueAt, paymentUrl: result.paymentUrl ?? null }, false);
    if (!result.success || !result.paymentRefId || !snapUrl || new URL(snapUrl).origin !== config.baseUrl || +booking.startTime <= Date.now()) {
      throw new PaymentActionError(result.error || "Tautan Midtrans belum tersedia. Periksa status sebelum mencoba kembali.");
    }
    await tx.booking.update({ where: { id: bookingId }, data: {
      paymentUrl: snapUrl, paymentRefId: result.paymentRefId,
      midtransNextCheckAt: new Date(Math.min(Date.now() + 120000, +dueAt)),
    } });
    return paymentPath;
  }, { timeout: 25000 });
}
