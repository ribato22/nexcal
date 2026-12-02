import { addHours } from "date-fns";

export function earliestPatientChange() {
  return addHours(new Date(), 24);
}

export function patientBookingPermissions(booking: { status: string; startTime: Date; rescheduleCount: number }) {
  if (!["PENDING", "CONFIRMED"].includes(booking.status)) {
    return { canCancel: false, canReschedule: false, reason: "Reservasi sudah tidak aktif." };
  }
  if (booking.startTime < earliestPatientChange()) {
    return { canCancel: false, canReschedule: false, reason: "Perubahan hanya bisa dilakukan minimal 24 jam sebelum jadwal." };
  }
  return { canCancel: true, canReschedule: booking.rescheduleCount < 1, reason: undefined };
}
