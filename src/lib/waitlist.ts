import type { Prisma } from "@prisma/client";
import { format, isValid, parse, startOfDay } from "date-fns";
import { z } from "zod";
import { readProviderSlots } from "./provider-slots";
import { normalizeReminderPhone } from "./reminder-phone";
import type { ExistingBooking } from "./slots";

export class WaitlistError extends Error {}

export function waitlistDay(date: string) {
  const day = parse(date, "yyyy-MM-dd", new Date());
  if (!isValid(day) || format(day, "yyyy-MM-dd") !== date || day < startOfDay(new Date())) {
    throw new WaitlistError("Pilih tanggal hari ini atau sesudahnya.");
  }
  return day;
}

const request = z.object({
  date: z.string().length(10),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  patientName: z.string().trim().min(2).max(100),
  patientPhone: z.string().max(32).transform(normalizeReminderPhone),
});

// Both public and front-desk callers verify service access, then lock the provider first.
export async function enrollWaitlist(
  tx: Prisma.TransactionClient,
  service: { id: string; userId: string; organizationId: string; duration: number; bufferTime: number },
  busy: ExistingBooking[],
  input: z.input<typeof request>,
) {
  const parsed = request.safeParse(input);
  if (!parsed.success || !parsed.data.patientPhone) {
    throw new WaitlistError("Periksa nama, nomor telepon, tanggal dan jam yang dipilih.");
  }
  const { date, patientName, patientPhone } = parsed.data;
  const day = waitlistDay(date);
  const startTime = parse(parsed.data.startTime, "HH:mm", day);
  const slots = await readProviderSlots(day, service, busy, tx);
  if (startTime <= new Date() || !slots.some(slot => slot.startTime === parsed.data.startTime && !slot.available)) {
    throw new WaitlistError("Jam ini sudah berubah. Periksa jadwal terbaru dan pilih jam yang masih penuh.");
  }
  await tx.waitlistEntry.create({ data: {
    organizationId: service.organizationId, serviceTypeId: service.id,
    // Assign the queue time after locking the provider, not at transaction start.
    patientName, patientPhone: "+" + patientPhone, startTime, createdAt: new Date(),
  } });
}
