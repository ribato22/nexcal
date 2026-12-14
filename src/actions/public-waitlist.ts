"use server";

import { subMinutes } from "date-fns";
import { z } from "zod";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { DeskVisitError, loadClinicService, lockClinicService } from "@/lib/desk-visit";
import { prisma } from "@/lib/prisma";
import { normalizeReminderPhone } from "@/lib/reminder-phone";
import { enrollWaitlist, WaitlistError, waitlistDay } from "@/lib/waitlist";

const registration = z.object({
  serviceTypeId: z.string().min(1).max(128), date: z.iso.date(), startTime: z.iso.time({ precision: -1 }),
  patientName: z.string().trim().min(2).max(100), patientPhone: z.string().max(32),
  consent: z.literal(true),
});

export async function joinPublicWaitlist(input: unknown) {
  const request = registration.safeParse(input);
  const phone = request.success && normalizeReminderPhone(request.data.patientPhone);
  if (!request.success || !phone) {
    return { success: false, error: "Periksa data diri, jam pilihan dan persetujuan untuk dihubungi." } as const;
  }
  const data = request.data;
  try {
    const date = waitlistDay(data.date);
    const service = await loadClinicService(data.serviceTypeId);
    const busy = await getCalendarBusyPeriods(service.calendarFeedUrl, date, service.bufferTime, true);
    await prisma.$transaction(async tx => {
      await lockClinicService(tx, service);
      const recent = await tx.waitlistEntry.count({
        where: { serviceTypeId: service.id, patientPhone: "+" + phone, createdAt: { gte: subMinutes(new Date(), 10) } },
      });
      if (recent >= 5) throw new WaitlistError("Terlalu banyak permintaan. Coba lagi dalam 10 menit atau hubungi klinik.");
      await enrollWaitlist(tx, service, busy, data);
    });
  } catch (error) {
    // Duplicate submissions receive the same acknowledgement, with no queue or patient data.
    if (!(error instanceof Error && "code" in error && error.code === "P2002")) {
      const known = error instanceof WaitlistError || error instanceof DeskVisitError || error instanceof CalendarFeedError;
      return { success: false, error: known ? error.message : "Pendaftaran belum berhasil. Coba lagi atau hubungi klinik." } as const;
    }
  }
  return { success: true } as const;
}
