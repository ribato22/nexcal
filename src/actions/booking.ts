"use server";

import { prisma } from "@/lib/prisma";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { toDatabaseDate } from "@/lib/booking-date";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { z } from "zod";
import { lockProviderSchedule, readProviderSlots } from "@/lib/provider-slots";
import { parse, startOfDay, addMinutes } from "date-fns";
import { queueBookingReceived } from "@/lib/booking-lifecycle-queue";
import { getPaymentProvider, isPaymentEnabled, calculatePaymentAmount } from "@/lib/payment/core";
import { isWhatsAppReminderEnabled } from "@/lib/whatsapp";
import { reminderScheduledFor } from "@/lib/booking-reminder-time";
import { normalizeReminderPhone } from "@/lib/reminder-phone";


// ============================================================
// Schema Validasi (Lapis 1: Zod)
// ============================================================

const bookingSchema = z.object({
  serviceTypeId: z.string().min(1, "Pilih jenis layanan."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tanggal tidak valid."),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, "Waktu tidak valid."),
  patientName: z
    .string()
    .min(2, "Nama minimal 2 karakter.")
    .max(100, "Nama terlalu panjang."),
  patientPhone: z
    .string()
    .min(10, "Nomor WhatsApp minimal 10 digit.")
    .max(20, "Nomor WhatsApp terlalu panjang.")
    .regex(/^[0-9+\-\s]+$/, "Format nomor tidak valid."),
  patientNotes: z.string().max(500, "Catatan terlalu panjang.").optional(),
});

// ============================================================
// Server Action: createBooking
// Anti Double-Booking 3 Lapis:
// 1. Validasi Zod
// 2. Re-check slot availability
// 3. PostgreSQL exclusion constraint
// ============================================================

export interface BookingResult {
  success: boolean;
  error: string | null;
  bookingId: string | null;
  summary: {
    serviceName: string;
    date: string;
    time: string;
    patientName: string;
    paymentUrl?: string; // URL redirect ke gateway pembayaran
    totalPrice?: number;
    paymentAmount?: number;
    paymentDueAt?: string;
    reminderPreference?: "requested" | "unavailable";
    manageUrl?: string;  // URL portal pasien (self-service)
  } | null;
}

export async function createBookingAction(
  _prevState: BookingResult,
  formData: FormData
): Promise<BookingResult> {
  const empty: BookingResult = { success: false, error: null, bookingId: null, summary: null };

  try {
    // ============================================
    // LAPIS 1: Validasi Zod
    // ============================================
    const raw = {
      serviceTypeId: formData.get("serviceTypeId") as string,
      date: formData.get("date") as string,
      startTime: formData.get("startTime") as string,
      patientName: formData.get("patientName") as string,
      patientPhone: formData.get("patientPhone") as string,
      patientNotes: (formData.get("patientNotes") as string) || undefined,
    };

    const parsed = bookingSchema.safeParse(raw);
    if (!parsed.success) {
      const firstError = parsed.error.issues[0]?.message || "Data tidak valid.";
      return { ...empty, error: firstError };
    }

    const { serviceTypeId, date, startTime, patientName, patientPhone, patientNotes } = parsed.data;

    // Ambil data layanan
    const service = await prisma.serviceType.findUnique({
      where: { id: serviceTypeId, isActive: true, user: { role: { not: "RECEPTIONIST" }, deactivatedAt: null } },
      select: { duration: true, bufferTime: true, userId: true, name: true, price: true, dpPercentage: true },
    });

    const serviceUnavailable = "Layanan sudah tidak tersedia. Muat ulang halaman untuk memilih layanan lain.";
    if (!service) return { ...empty, error: serviceUnavailable };

    // Ambil nama klinik/bisnis dan orgId dari pemilik
    const owner = await prisma.user.findUnique({
      where: { id: service.userId },
      select: { clinicName: true, organizationId: true, calendarFeedUrl: true, organization: { select: { paymentHoldMinutes: true } } },
    });

    // Hitung waktu mulai dan selesai
    const targetDate = parse(date, "yyyy-MM-dd", new Date());
    const refDate = startOfDay(targetDate);
    const slotStart = parse(startTime, "HH:mm", refDate);
    const slotEnd = addMinutes(slotStart, service.duration);
    if (!Number.isFinite(+slotStart)) return { ...empty, error: "Tanggal atau waktu tidak valid." };

    // ============================================
    // LAPIS 2: Re-check slot sebelum insert
    // ============================================
    const calendarBusy = await getCalendarBusyPeriods(owner?.calendarFeedUrl, targetDate, service.bufferTime, true);
    const slotUnavailable = "Maaf, slot ini sudah tidak tersedia. Silakan pilih waktu lain.";

    // ============================================
    // LAPIS 3: Insert dengan DB constraint catch
    // ============================================
    try {
      // Hitung harga & DP
      const isPaid = service.price > 0;
      const online = isPaid && await isPaymentEnabled(owner?.organizationId);
      const reminderRequested = formData.get("whatsappReminderOptIn") === "on";
      const offeredOrganization = formData.get("expectedReminderOrganizationId");
      const reminderOrganizationId = reminderRequested && owner?.organizationId === offeredOrganization &&
        await isWhatsAppReminderEnabled(owner?.organizationId) ? owner.organizationId : null;
      if (reminderOrganizationId && !normalizeReminderPhone(patientPhone)) {
        return { ...empty, error: "Untuk pengingat WhatsApp, gunakan nomor seluler Indonesia atau nomor internasional dengan awalan +." };
      }
      const holdMinutes = owner?.organization?.paymentHoldMinutes ?? 30;
      const paymentAmount = isPaid
        ? calculatePaymentAmount(service.price, service.dpPercentage)
        : 0;
      const quoteChanged = "Rincian biaya telah berubah. Muat ulang halaman untuk memeriksa biaya terbaru sebelum memesan.";
      const expectedTotal = formData.get("expectedTotal");
      const expectedDueNow = formData.get("expectedDueNow");
      if ((expectedTotal !== null || expectedDueNow !== null) &&
          (expectedTotal !== String(service.price) || expectedDueNow !== String(online ? paymentAmount : 0))) {
        return { ...empty, error: quoteChanged };
      }

      const booking = await prisma.$transaction(async tx => {
        // Match the reminder worker's lock order when a clinic disables delivery during checkout.
        if (reminderOrganizationId) {
          await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${reminderOrganizationId} FOR SHARE`;
        }
        // An admin can retire the service while the calendar is being checked.
        // Hold a shared lock only through the insert, before contacting the payment gateway.
        await lockProviderSchedule(tx, service.userId);
        const active = await tx.$queryRaw<{ price: number; dp_percentage: number; duration: number; buffer_time: number }[]>`
          SELECT s.price, s.dp_percentage, s.duration, s.buffer_time FROM service_types s
          JOIN users u ON u.id = s.user_id
          WHERE s.id = ${serviceTypeId} AND s.is_active AND u.role <> 'RECEPTIONIST' AND u.deactivated_at IS NULL FOR SHARE OF s
        `;
        if (!active.length) return { error: serviceUnavailable };
        const current = active[0];
        if (current.price !== service.price || current.dp_percentage !== service.dpPercentage) return { error: quoteChanged };
        if (current.duration !== service.duration || current.buffer_time !== service.bufferTime) return { error: slotUnavailable };
        const slots = await readProviderSlots(targetDate, service, calendarBusy, tx);
        if (!slots.some(slot => slot.startTime === startTime && slot.available)) return { error: slotUnavailable };
        const created = await tx.booking.create({
          data: {
            userId: service.userId,
            serviceTypeId,
            date: toDatabaseDate(targetDate),
            startTime: slotStart,
            endTime: slotEnd,
            patientName,
            patientPhone,
            patientNotes: patientNotes || null,
            whatsappReminderOptIn: !!reminderOrganizationId && reminderScheduledFor(slotStart) >= new Date(),
            whatsappReminderOrganizationId: reminderOrganizationId,
            status: "PENDING",
            paymentStatus: isPaid ? "UNPAID" : "PAID",
            totalPrice: service.price,
            dpAmount: paymentAmount,
            paymentGateway: online ? "MIDTRANS" : null,
            paymentDueAt: online ? addMinutes(new Date(), holdMinutes) : null,
          },
        });
        await queueBookingReceived(tx, created.id);
        return created;
      });
      if ("error" in booking) return { ...empty, error: booking.error };

      // Jika layanan berbayar dan gateway dikonfigurasi → buat transaksi
      let paymentUrl: string | undefined;
      if (online && booking.paymentDueAt) {
        try {
          const provider = getPaymentProvider(owner?.organizationId);
          const txResult = await provider.createTransaction({
            bookingId: booking.id,
            amount: paymentAmount,
            customerName: patientName,
            customerPhone: patientPhone,
            serviceName: service.name,
            merchantName: owner?.clinicName || undefined,
            hold: { minutes: holdMinutes, dueAt: booking.paymentDueAt },
          });

          if (txResult.success && txResult.paymentRefId) {
            const saved = await prisma.booking.updateMany({
              where: { id: booking.id, status: "PENDING", paymentStatus: "UNPAID",
                paymentDueAt: { gt: new Date() }, receipts: { none: {} } },
              data: {
                paymentRefId: txResult.paymentRefId,
                paymentUrl: txResult.paymentUrl || null,
              },
            });
            if (saved.count) paymentUrl = txResult.paymentUrl;
          }
        } catch (paymentErr) {
          // Payment gateway error tidak membatalkan booking
          console.error("[Payment] Gateway error (booking tetap dibuat):", paymentErr);
        }
      }

      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
      const manageUrl = `${appUrl}/booking/manage/${booking.managementToken}`;

      return {
        success: true,
        error: null,
        bookingId: booking.id,
        summary: {
          serviceName: service.name,
          date,
          time: startTime,
          patientName,
          paymentUrl: paymentUrl ? `${manageUrl}/pay` : undefined,
          totalPrice: isPaid ? service.price : undefined,
          paymentAmount: online ? paymentAmount : 0,
          paymentDueAt: booking.paymentDueAt?.toISOString(),
          reminderPreference: reminderRequested ? (booking.whatsappReminderOptIn ? "requested" : "unavailable") : undefined,
          manageUrl,
        },
      };
    } catch (dbError: unknown) {
      if (isBookingSlotConflict(dbError)) {
        return {
          ...empty,
          error: "Slot ini baru saja dipesan oleh orang lain. Silakan pilih waktu lain.",
        };
      }
      throw dbError; // Re-throw unexpected errors
    }
  } catch (error) {
    return {
      ...empty,
      error: error instanceof CalendarFeedError ? error.message : "Terjadi kesalahan sistem. Silakan coba lagi.",
    };
  }
}
