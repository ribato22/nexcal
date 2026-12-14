"use server";

import { prisma } from "@/lib/prisma";
import { readNearestProviderSlots, readProviderSlots } from "@/lib/provider-slots";
import { isPaymentEnabled, calculatePaymentAmount } from "@/lib/payment/core";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import type { TimeSlot } from "@/lib/slots";
import { isWhatsAppReminderEnabled } from "@/lib/whatsapp";
import { reminderScheduledFor } from "@/lib/booking-reminder-time";
import { parse } from "date-fns";

/**
 * Mengambil daftar provider (staf/praktisi) untuk halaman publik booking.
 * Hanya menampilkan user yang memiliki layanan aktif.
 */
export async function getProviders(): Promise<
  Array<{ id: string; name: string; clinicName: string | null }>
> {
  return prisma.user.findMany({
    where: {
      role: { not: "RECEPTIONIST" },
      deactivatedAt: null,
      serviceTypes: { some: { isActive: true } },
    },
    select: {
      id: true,
      name: true,
      clinicName: true,
    },
    orderBy: { name: "asc" },
  });
}

/**
 * Mengambil slot yang tersedia untuk tanggal dan layanan tertentu.
 * Dipanggil dari halaman publik booking (tanpa auth).
 */
function findActiveService(serviceTypeId: string) {
  return prisma.serviceType.findUnique({
    where: { id: serviceTypeId, isActive: true, user: { role: { not: "RECEPTIONIST" }, deactivatedAt: null } },
    select: { duration: true, bufferTime: true, userId: true, isVirtual: true,
      user: { select: { calendarFeedUrl: true, organizationId: true } } },
  });
}

export async function getAvailableSlotsAction(
  dateStr: string,
  serviceTypeId: string
): Promise<{ slots: (TimeSlot & { reminderEligible: boolean; waitlistEligible?: boolean })[]; error: string | null; serviceUnavailable?: true }> {
  try {
    const service = await findActiveService(serviceTypeId);

    if (!service) {
      return { slots: [], error: "Layanan sudah tidak tersedia. Muat ulang halaman untuk memilih layanan lain.", serviceUnavailable: true };
    }

    const targetDate = parse(dateStr, "yyyy-MM-dd", new Date());
    if (!Number.isFinite(+targetDate)) return { slots: [], error: "Tanggal tidak valid." };
    const calendarBusy = await getCalendarBusyPeriods(service.user.calendarFeedUrl, targetDate, service.bufferTime);
    const slots = await readProviderSlots(targetDate, service, calendarBusy);
    const now = new Date();
    return {
      slots: slots.map(slot => {
        const start = parse(slot.startTime, "HH:mm", targetDate);
        const canWait = !slot.available && start > now && !service.isVirtual && service.user.organizationId;
        return { ...slot, reminderEligible: reminderScheduledFor(start) >= now, ...(canWait && { waitlistEligible: true }) };
      }),
      error: null,
    };
  } catch (error) {
    return { slots: [], error: error instanceof CalendarFeedError ? error.message : "Gagal memuat slot. Silakan coba lagi." };
  }
}

export async function getNearestSlotsAction(serviceTypeId: string) {
  try {
    const service = await findActiveService(serviceTypeId);
    if (!service) return { suggestions: [], error: "Layanan sudah tidak tersedia.", serviceUnavailable: true };
    const suggestions = await readNearestProviderSlots(service, service.user.calendarFeedUrl);
    return { suggestions, error: null };
  } catch (error) {
    return { suggestions: [], error: error instanceof CalendarFeedError ? error.message : "Jadwal terdekat belum dapat dimuat." };
  }
}

/**
 * Mengambil daftar layanan aktif milik provider tertentu (untuk halaman publik).
 */
export async function getActiveServices(providerId?: string) {
  const services = await prisma.serviceType.findMany({
    where: {
      isActive: true,
      user: { role: { not: "RECEPTIONIST" }, deactivatedAt: null },
      ...(providerId ? { userId: providerId } : {}),
    },
    select: {
      id: true,
      name: true,
      duration: true,
      price: true,
      dpPercentage: true,
      description: true,
      color: true,
      userId: true,
      user: { select: { name: true, organizationId: true, organization: { select: { name: true } } } },
    },
    orderBy: { name: "asc" },
  });
  const merchants = new Set(services.filter(s => s.price > 0).map(s => s.user.organizationId));
  const organizations = new Set(services.map(s => s.user.organizationId));
  const [payments, reminders] = await Promise.all([
    Promise.all([...merchants].map(async id => [id, await isPaymentEnabled(id)] as const)),
    Promise.all([...organizations].map(async id => [id, await isWhatsAppReminderEnabled(id)] as const)),
  ]);
  const enabled = new Map(payments);
  const reminderEnabled = new Map(reminders);
  return services.map(({ user, ...service }) => ({
    ...service, user: { name: user.name },
    reminderOrganizationId: reminderEnabled.get(user.organizationId) ? user.organizationId : null,
    reminderClinicName: reminderEnabled.get(user.organizationId) ? user.organization?.name : undefined,
    dueNow: enabled.get(user.organizationId) ? calculatePaymentAmount(service.price, service.dpPercentage) : 0,
  }));
}
