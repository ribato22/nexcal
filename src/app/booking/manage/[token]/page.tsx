import { notFound } from "next/navigation";
import { format } from "date-fns";
import { id as localeId } from "date-fns/locale";
import { getBookingByToken } from "@/actions/booking-manage";
import { earliestPatientChange, patientBookingPermissions } from "@/lib/patient-booking-policy";
import { formatBookingTime, fromDatabaseDate } from "@/lib/booking-date";
import { PaymentDetails } from "@/components/booking/payment-details";
import { DetailLine, PatientHeader } from "@/components/booking/patient-header";
import PatientPortalClient, { PatientReminderControl } from "./client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kelola reservasi", referrer: "no-referrer", robots: { index: false, follow: false } };

const statusLabels: Record<string, string> = {
  PENDING: "Menunggu konfirmasi", CONFIRMED: "Dikonfirmasi", COMPLETED: "Selesai",
  CANCELLED: "Dibatalkan", NO_SHOW: "Tidak hadir",
};

export default async function ManageBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const booking = await getBookingByToken(token);
  if (!booking) notFound();

  const modification = patientBookingPermissions(booking);
  const date = fromDatabaseDate(booking.date);
  const schedulingZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dayLabel = format(date, "EEEE, d MMMM yyyy", { locale: localeId });
  const timeLabel = `${formatBookingTime(booking.startTime, schedulingZone)} – ${formatBookingTime(booking.endTime, schedulingZone)} ${schedulingZone}`;
  const active = ["PENDING", "CONFIRMED"].includes(booking.status);
  return (
    <div className="pt-world">
      <PatientHeader clinic={booking.user.clinicName} />
      <main className="pt-frame pt-portal">
        <header className="pt-portal-intro"><h1 className="pt-title">Reservasi Anda.</h1><span className="pt-status" data-status={booking.status}>{statusLabels[booking.status] || booking.status}</span></header>
        {booking.status === "CANCELLED" && (booking.paymentStatus === "REFUNDED"
          ? <p className="pt-note">Dana Anda sudah dikembalikan. Reservasi ini tetap dibatalkan.</p>
          : booking.paymentStatus === "REVIEW" && booking.amountReceived > 0
            ? <p className="pt-notice-error">Jadwal ini sudah dibatalkan. Lihat rincian pembayaran di bawah.</p>
            : booking.cancelReason && <p className="pt-notice-error">Alasan pembatalan: {booking.cancelReason}</p>)}
        <div className="pt-portal-grid">
          <section className="pt-sheet" aria-label="Detail reservasi">
            <div className="pt-appointment">
              <time dateTime={format(date, "yyyy-MM-dd")}><span>{format(date, "MMM", { locale: localeId })}</span><strong>{format(date, "d")}</strong></time>
              <div><h2>{booking.serviceType.name}</h2><p>{dayLabel}</p><p>{timeLabel}</p></div>
            </div>
            <dl className="pt-details">
              <DetailLine label="Praktisi">{booking.user.name}</DetailLine>
              <DetailLine label="Nama pasien">{booking.patientName}</DetailLine>
              <DetailLine label="Durasi">{booking.serviceType.duration} menit</DetailLine>
              {booking.serviceType.isVirtual && <DetailLine label="Jenis pertemuan">Online</DetailLine>}
              {booking.patientNotes && <DetailLine label="Catatan">{booking.patientNotes}</DetailLine>}
            </dl>
            {booking.status === "CONFIRMED" && <div className="pt-manage-link">
              <a className="pt-secondary" href={`/booking/manage/${encodeURIComponent(token)}/janji.ics`} aria-describedby="calendar-download-help" download>Unduh janji (.ics)</a>
              <p className="pt-help" id="calendar-download-help">Buka file di aplikasi kalender Anda. Unduh ulang jika jadwal berubah.</p>
            </div>}
            {booking.meetingUrl ? <a className="pt-secondary" href={booking.meetingUrl} target="_blank" rel="noopener noreferrer">Bergabung di Google Meet</a>
              : booking.serviceType.isVirtual && active && <p className="pt-note">{booking.confirmationRequested
                ? "Reservasi menunggu tautan Google Meet. Muat ulang halaman ini untuk memeriksa konfirmasi."
                : booking.status === "CONFIRMED"
                  ? "Hubungi pengelola untuk memperoleh tautan Google Meet."
                  : "Tautan Google Meet akan muncul setelah reservasi Anda dikonfirmasi."}</p>}
            {active && <PatientReminderControl token={token} optedIn={booking.whatsappReminderOptIn} />}
            <PatientPortalClient key={booking.id} token={token} canCancel={modification.canCancel} canReschedule={modification.canReschedule}
              scheduleRevision={booking.scheduleRevision} scheduleLabel={`${dayLabel}, pukul ${timeLabel}`}
              reason={modification.reason} bookingStatus={booking.status} rescheduleCount={booking.rescheduleCount}
              earliestDate={format(earliestPatientChange(), "yyyy-MM-dd")} schedulingZone={schedulingZone} />
          </section>
          {(booking.totalPrice > 0 || booking.amountReceived > 0) && <aside className="pt-summary pt-payment" aria-label="Informasi pembayaran">
            <h2>Pembayaran</h2><PaymentDetails booking={booking} showCheckout />
            {booking.status === "PENDING" && booking.paymentStatus === "UNPAID" && booking.paymentDueAt &&
              <p className="pt-note">Bayar sebelum {format(booking.paymentDueAt, "d MMM, HH:mm", { locale: localeId })} {schedulingZone} agar jadwal tetap tersimpan.</p>}
          </aside>}
        </div>
        <footer className="pt-receipt-foot">
          <span>Reservasi {booking.id.slice(0, 8)}… · Dibuat {format(booking.createdAt, "d MMM yyyy, HH:mm", { locale: localeId })} {schedulingZone}</span>
          {booking.user.phone && <span>Hubungi pengelola · {booking.user.phone}</span>}
        </footer>
      </main>
    </div>
  );
}
