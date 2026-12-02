"use server";

import { prisma } from "@/lib/prisma";
import { readProviderSlots } from "@/lib/provider-slots";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import type { TimeSlot } from "@/lib/slots";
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
export async function getAvailableSlotsAction(
  dateStr: string,
  serviceTypeId: string
): Promise<{ slots: TimeSlot[]; error: string | null }> {
  try {
    const service = await prisma.serviceType.findUnique({
      where: { id: serviceTypeId, isActive: true },
      select: { duration: true, bufferTime: true, userId: true, user: { select: { calendarFeedUrl: true } } },
    });

    if (!service) {
      return { slots: [], error: "Layanan sudah tidak tersedia. Muat ulang halaman untuk memilih layanan lain." };
    }

    const targetDate = parse(dateStr, "yyyy-MM-dd", new Date());
    if (!Number.isFinite(+targetDate)) return { slots: [], error: "Tanggal tidak valid." };
    const calendarBusy = await getCalendarBusyPeriods(service.user.calendarFeedUrl, targetDate, service.bufferTime);
    const slots = await readProviderSlots(targetDate, service, calendarBusy);
    return { slots, error: null };
  } catch (error) {
    return { slots: [], error: error instanceof CalendarFeedError ? error.message : "Gagal memuat slot. Silakan coba lagi." };
  }
}

/**
 * Mengambil daftar layanan aktif milik provider tertentu (untuk halaman publik).
 */
export async function getActiveServices(providerId?: string) {
  return prisma.serviceType.findMany({
    where: {
      isActive: true,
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
      user: { select: { name: true } },
    },
    orderBy: { name: "asc" },
  });
}
