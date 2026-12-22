"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { checkMidtransStatusAction, closeExpiredDepositAction, closeMidtransRecoveryAction, closeOverpaymentAction, closeUnpaidDepositAction, updateBookingStatus, markAsPaidAction, reconcileLegacyPaymentAction, requestDepositReviewAction, retryDeliveryAction, type BookingWithService } from "@/actions/admin-bookings";
import { Amount, PaymentDetails, formatRupiah } from "@/components/booking/payment-details";
import { cashierMethodLabel } from "@/lib/payment/receipt-report";
import { format } from "date-fns";
import { formatBookingTime, fromDatabaseDate } from "@/lib/booking-date";
import { id as idLocale } from "date-fns/locale";
import { ReceptionReschedule } from "./reception-reschedule";
import { OperationsDialog } from "./operations-dialog";
import { BookingTransferDialog } from "./booking-transfer-dialog";
import { BookingSeriesDialog } from "./booking-series-dialog";
import { SeriesManagementDialog } from "./series-management-dialog";
import { SeriesSummaryButton } from "./series-summary";
import { MidtransCheckoutLink } from "./midtrans-checkout-link";
import { eventLabels, notificationLabel } from "./notification-labels";
import type { CashierMethod } from "@prisma/client";
import type { VisitDayFilter } from "@/actions/admin-bookings";

// ============================================================
// Status Badge
// ============================================================

const statusMap: Record<string, { label: string; color: string }> = {
  PENDING: {
    label: "Menunggu",
    color: "ops-pill warn",
  },
  CONFIRMED: {
    label: "Dikonfirmasi",
    color: "ops-pill good",
  },
  CANCELLED: {
    label: "Dibatalkan",
    color: "ops-pill danger",
  },
  COMPLETED: {
    label: "Selesai",
    color: "ops-pill good",
  },
  NO_SHOW: {
    label: "Tidak Hadir",
    color: "ops-pill",
  },
};

function StatusBadge({ status }: { status: string }) {
  const info = statusMap[status] || statusMap.PENDING;
  return (
    <span
      className={info.color}
    >
      {info.label}
    </span>
  );
}

function reminderTimestamp(value: Date, timeZone: string) {
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone,
  }).format(value) + " " + timeZone;
}

function WhatsAppReminder({ booking, timeZone }: { booking: BookingWithService; timeZone: string }) {
  const reminder = booking.whatsappReminder;
  if (reminder?.status === "SENT" && (!reminder.lastSentFor || +reminder.lastSentFor === +booking.startTime)) {
    return <><strong>Terkirim</strong><p>Diterima MultiWA{reminder.sentAt ? ` · ${reminderTimestamp(reminder.sentAt, timeZone)}` : ""}</p></>;
  }
  if (reminder?.status === "FAILED" && reminder.failureReason === "delivery_unknown") {
    return <><strong>Pengiriman belum terverifikasi</strong><p>Periksa riwayat MultiWA sebelum menghubungi pasien.</p></>;
  }
  if (reminder?.status === "FAILED" && reminder.failureReason === "restore_review") {
    return <><strong>Ditahan setelah pemulihan</strong><p>Periksa riwayat MultiWA dan persetujuan pasien. Pengingat lama tidak akan dikirim ulang.</p></>;
  }
  if (reminder?.status === "SENDING") return <strong>Sedang dikirim</strong>;
  if (reminder?.status === "CANCELLED") return <strong>Dibatalkan</strong>;
  if (!booking.whatsappReminderOptIn) return <strong>Tidak diaktifkan pasien</strong>;
  if (reminder?.status === "SCHEDULED") return <><strong>Terjadwal</strong><p>{reminderTimestamp(reminder.scheduledFor, timeZone)}</p></>;
  if (reminder?.status === "FAILED") return <><strong>Gagal dikirim</strong><p>{
    reminder.failureReason === "invalid_phone" ? "Nomor WhatsApp pasien tidak valid." : "Periksa koneksi MultiWA di Pengaturan."
  }</p></>;
  if (reminder?.status === "SKIPPED") return <><strong>Tidak dikirim</strong><p>{
    reminder.failureReason === "too_late" ? "Waktu konfirmasi sudah melewati jadwal pengingat." :
    reminder.failureReason === "not_configured" ? "Pengingat WhatsApp klinik tidak aktif." :
    "Waktu pengiriman sudah lewat."
  }</p></>;
  return <strong>{booking.status === "PENDING" ? "Menunggu konfirmasi" : "Tidak terjadwal"}</strong>;
}

function DepositReview({ booking, timeZone, reception }: {
  booking: BookingWithService; timeZone: string; reception: boolean;
}) {
  const router = useRouter();
  const [sending, start] = useTransition();
  const [error, setError] = useState("");
  const request = booking.depositReviewRequest;
  const pending = request?.state === "pending";
  const followUp = request?.state === "expired" || request?.state === "late" || request?.state === "check" ||
    request?.state === "cancelled" || request?.state === "cancelledPending";
  useEffect(() => {
    if (!pending && !followUp) return;
    const refresh = () => { if (!document.hidden && navigator.onLine) router.refresh(); };
    const timer = window.setInterval(refresh, 20_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [pending, followUp, router]);

  if (request) return <div className="mt-3 border-t border-[var(--nc-line)] pt-3" role="status">
    <strong>{followUp ? "Perlu pemeriksaan pemilik" : pending ? (reception ? "Menunggu pemilik" : "Permintaan cek DP")
      : request.state === "received" ? "Pemeriksaan selesai · DP tercatat" : "Permintaan cek DP ditutup"}</strong>
    {followUp && (booking.cancelledByPatient || booking.cancelledByClinic ? <p>
      {booking.cancelledByClinic ? "Klinik" : "Pasien"} membatalkan reservasi. {request.state === "cancelled"
      ? "Pembayaran perlu ditinjau oleh pemilik." : "DP belum tercatat. Menunggu pemeriksaan pemilik."}</p> :
      <p>Reservasi kedaluwarsa. {request.state === "late"
      ? "DP masuk setelah batas pembayaran." : request.state === "check"
        ? "Status transaksi perlu ditinjau." : "Belum ada kuitansi DP."} Jadwal lama tidak ditahan.</p>)}
    <p>{request.requestedByName} menandai DP pada {reminderTimestamp(request.requestedAt, timeZone)}.</p>
    {request.noReceiptDecision && <div className="mt-2 [overflow-wrap:anywhere]">
      <strong>Pemeriksaan tanpa penerimaan</strong>
      <p>{request.noReceiptDecision.reviewedByName} · {reminderTimestamp(request.noReceiptDecision.reviewedAt, timeZone)}</p>
      <p className="whitespace-pre-wrap">{request.noReceiptDecision.note}</p>
    </div>}
  </div>;
  if (!reception || !booking.canRequestDepositReview) return null;

  function mark() {
    setError("");
    start(async () => {
      try {
        const result = await requestDepositReviewAction({
          bookingId: booking.id, scheduleRevision: booking.scheduleRevision, dpAmount: booking.dpAmount,
        });
        if (!result.success) {
          setError(result.error);
          router.refresh();
        }
      } catch {
        setError("Permintaan belum terkonfirmasi. Periksa koneksi lalu coba lagi.");
      }
    });
  }
  return <div className="mt-3 border-t border-[var(--nc-line)] pt-3">
    <p>Pasien sudah membayar DP? Minta pemilik memeriksanya. Penandaan ini tidak mengubah saldo.</p>
    <button type="button" className="ops-detail-trigger disabled:opacity-60" disabled={sending} onClick={mark}>
      {sending ? "Menandai…" : "Tandai untuk pemilik"}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

const recoveryLabels: Record<string, string> = {
  CHECKING: "Sedang memeriksa transaksi",
  INTERRUPTED: "Pemeriksaan terputus",
  SUPERSEDED: "Data berubah saat pemeriksaan",
  PAID: "Pembayaran terverifikasi",
  PENDING: "Menunggu pembayaran",
  FAILED: "Pembayaran gagal",
  EXPIRED: "Transaksi kedaluwarsa",
  DENIED_OR_CANCELLED: "Transaksi ditolak atau dibatalkan",
  REFUND_NOTICE: "Midtrans melaporkan pengembalian",
  REVIEW: "Transaksi perlu ditinjau",
  NOT_FOUND: "Transaksi belum ditemukan",
};

function MidtransRecovery({ booking, timeZone }: { booking: BookingWithService; timeZone: string }) {
  const checks = booking.midtransRecoveryChecks;
  if (!checks?.length) return null;
  const decision = booking.midtransRecoveryReview?.noReceiptDecision;
  return <div className="mt-3 border-t border-[var(--nc-line)] pt-3">
    {!booking.midtransRecoveryReview?.deadline && checks.some(check => check.needsReview) &&
      <p>Cocokkan transaksi di dasbor Midtrans, lalu cek statusnya di sini.</p>}
    <details>
      <summary className="ops-detail-trigger">Riwayat pemeriksaan otomatis</summary>
      <p>Jadwal awal pemeriksaan · {reminderTimestamp(checks[0].scheduledFor, timeZone)}</p>
      <ol className="ops-transfer-history mt-3">{checks.map(check => <li key={check.attempt}>
        <strong>Pemeriksaan {check.attempt} · {recoveryLabels[check.outcome] ?? "Status belum terverifikasi"}</strong>
        <p>{reminderTimestamp(check.startedAt, timeZone)}</p>
      </li>)}</ol>
    </details>
    {decision && <div className="mt-2 [overflow-wrap:anywhere]" role="status">
      <strong>{booking.amountReceived > 0 ? "Pemeriksaan sebelumnya ditutup tanpa penerimaan" : "Pemeriksaan Midtrans ditutup tanpa penerimaan"}</strong>
      <p>{decision.reviewedByName} · {reminderTimestamp(decision.reviewedAt, timeZone)}</p>
      <p className="whitespace-pre-wrap">{decision.note}</p>
    </div>}
  </div>;
}

function MidtransStatusCheck({ booking, keepInDetail }: {
  booking: BookingWithService; keepInDetail: (row: BookingWithService) => void;
}) {
  const [checking, startCheck] = useTransition();
  const [feedback, setFeedback] = useState<{ message?: string; error?: string }>({});
  const [showDanaInput, setShowDanaInput] = useState(false);
  const [danaTransactionId, setDanaTransactionId] = useState("");
  const danaId = useId();

  function check() {
    if (checking) return;
    keepInDetail(booking);
    setFeedback({});
    startCheck(async () => {
      try {
        const result = await checkMidtransStatusAction(booking.id, showDanaInput ? danaTransactionId.trim() || undefined : undefined);
        if (!result.success) {
          if (result.canCheckDana) setShowDanaInput(true);
          setFeedback({ error: result.error });
          return;
        }
        keepInDetail(result.booking);
        setFeedback({ message: result.message });
      } catch {
        setFeedback({ error: "Hasil pemeriksaan belum diterima. Coba cek status Midtrans lagi." });
      }
    });
  }

  return <form className="mt-1" onSubmit={event => { event.preventDefault(); check(); }}>
    <div className="flex flex-wrap items-center gap-x-4">
      <button type="submit" className="ops-detail-trigger disabled:opacity-60" disabled={checking}>
        Cek status Midtrans
      </button>
      <button type="button" className="text-sm text-[var(--nc-muted)] underline underline-offset-2"
        aria-controls={danaId} aria-expanded={showDanaInput} disabled={checking} onClick={() => setShowDanaInput(!showDanaInput)}>
        Bayar dengan DANA?
      </button>
    </div>
    <div id={danaId} hidden={!showDanaInput} className="mt-2">
      <label className="block">
        ID transaksi DANA (opsional)
        <input className="mt-1 block w-full rounded-lg border border-[var(--nc-line)] px-3 py-2"
          value={danaTransactionId} onChange={event => setDanaTransactionId(event.target.value)} maxLength={128}
          aria-describedby={`${danaId}-hint`} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="go" disabled={checking} />
      </label>
      <p id={`${danaId}-hint`}>Salin Transaction ID dari detail transaksi di dasbor Midtrans.</p>
    </div>
    <p role="status">{checking ? "Memeriksa pembayaran di Midtrans…" : feedback.message}</p>
    {feedback.error && <p role="alert">{feedback.error}</p>}
  </form>;
}

type KeepInDetail = (row: BookingWithService | string, reviewError?: string) => void;

function ReviewRecord({ review, title, timeZone, current = false }: {
  review: NonNullable<BookingWithService["expiredDepositReview"]>; title: string; timeZone: string; current?: boolean;
}) {
  return <div className="space-y-1 [overflow-wrap:anywhere]" role={current ? "status" : undefined}>
    <strong>{title}</strong>
    <p>{review.reviewedByName} · {reminderTimestamp(review.reviewedAt, timeZone)}</p>
    <p className="whitespace-pre-wrap">{review.note}</p>
  </div>;
}

function PaymentReview({ booking, timeZone, keepInDetail }: {
  booking: BookingWithService; timeZone: string; keepInDetail: KeepInDetail;
}) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [pending, start] = useTransition();
  const hintId = useId();
  const expired = Boolean(booking.expiredDepositState || booking.expiredDepositReview || booking.cashierCancellationReview);
  const recoveryDeadline = booking.midtransRecoveryReview?.deadline;
  const deadline = recoveryDeadline ?? booking.depositReviewRequest?.deadline;
  const actor = booking.clinicCancellation;
  const mixed = booking.mixedRefund;
  const cashierMethod = booking.cashierRefundMethod;
  const deposit = booking.dpAmount > 0 && booking.dpAmount < booking.totalPrice;
  const onlinePayment = deposit ? "DP Midtrans" : "Pembayaran Midtrans";
  const expiredTitle = booking.cancelledByClinic ? "Pembayaran pada reservasi yang dibatalkan klinik"
    : booking.cancelledByPatient ? "Pembayaran pada reservasi yang dibatalkan pasien"
    : booking.amountReceived === booking.totalPrice
    ? "Pembayaran penuh setelah batas waktu" : "Peninjauan DP terlambat";
  const review = booking.expiredDepositReview ?? (booking.expiredDepositState || recoveryDeadline
    ? null : booking.cashierCancellationReview ?? booking.overpaymentReview);
  const canClose = !!deadline || (expired ? booking.expiredDepositState === "READY" : booking.canCloseOverpayment);
  const netReceived = booking.amountReceived - booking.amountRefunded;
  if (!deadline && !expired && !review && (booking.paymentStatus !== "REVIEW" || booking.amountReceived <= booking.totalPrice)) return null;

  function closeReview() {
    const trimmed = note.trim();
    if (!trimmed || pending || !canClose || review) return;
    keepInDetail(booking);
    start(async () => {
      try {
        const closeUnpaid = recoveryDeadline ? closeMidtransRecoveryAction : closeUnpaidDepositAction;
        const result = deadline ? await closeUnpaid(booking.id, deadline, trimmed)
          : expired ? await closeExpiredDepositAction(booking.id, trimmed, booking.amountReceived)
          : await closeOverpaymentAction(booking.id, trimmed);
        if (result.success) keepInDetail(result.booking);
        else keepInDetail(result.booking ?? booking.id, result.error);
      } catch {
        keepInDetail(booking.id, "Hasil peninjauan belum diterima. Periksa status pembayaran sebelum mencoba lagi.");
      }
      router.refresh();
    });
  }

  return <section>
    <h3>{deadline ? (deposit ? "DP belum ditemukan" : "Pembayaran Midtrans belum ditemukan")
      : expired ? expiredTitle : "Peninjauan kelebihan pembayaran"}</h3>
    {actor && <p className="[overflow-wrap:anywhere]">
      Dibatalkan oleh {actor.name} ({actor.role === "OWNER" ? "Pemilik" : "Praktisi"}) · {reminderTimestamp(actor.at, timeZone)}
    </p>}
    {cashierMethod && <dl aria-label="Pengembalian kasir" className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <dt className="text-[var(--nc-muted)]">Metode pembayaran</dt>
        <dd className="font-medium">{cashierMethodLabel(cashierMethod)}</dd>
      </div>
      <Amount label="Bruto" value={booking.amountReceived} />
      <Amount label="Sisa pengembalian" value={netReceived} />
    </dl>}
    {cashierMethod && booking.paymentGateway === "MIDTRANS" && <p>
      {onlinePayment} belum tercatat. Jika dana masuk kemudian, periksa juga kuitansi Midtrans di tugas pemilik.
    </p>}
    {booking.overpaymentReview && review !== booking.overpaymentReview && <ReviewRecord
      title="Peninjauan kelebihan bayar sebelumnya" review={booking.overpaymentReview} timeZone={timeZone} />}
    {booking.cashierCancellationReview && review !== booking.cashierCancellationReview && <ReviewRecord
      title="Peninjauan kasir sebelumnya" review={booking.cashierCancellationReview} timeZone={timeZone} />}
    {review ? <ReviewRecord current review={review} timeZone={timeZone}
      title={booking.paymentStatus === "REVIEW" ? "Peninjauan sebelumnya ditutup" : "Peninjauan ditutup"} /> : <>
      {cashierMethod && !deadline ? <p>{canClose
        ? "Cocokkan kuitansi kasir dengan bukti pengembalian sebelum menutup peninjauan."
        : "Catat dana yang sudah dikembalikan pada kuitansi kasir. Peninjauan bisa ditutup setelah sisa pengembalian mencapai Rp0."}</p>
      : mixed ? <>
        <p className="font-medium">Sisa pengembalian</p>
        <dl aria-label="Sisa pengembalian" className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <dt>{onlinePayment}</dt><dd className="font-medium tabular-nums">{formatRupiah(mixed.midtrans)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt>Pelunasan kasir</dt><dd className="font-medium tabular-nums">{formatRupiah(mixed.cashier)}</dd>
          </div>
        </dl>
        <p>{canClose
          ? "Pengembalian kedua kuitansi sudah lengkap. Cocokkan dengan bukti pengembalian sebelum menutup peninjauan."
          : "Catat setiap pengembalian pada kuitansi asal. Peninjauan bisa ditutup setelah kedua saldo mencapai Rp0."}</p>
      </> : booking.expiredDepositState === "REFUND" && <p>
        {!booking.cancelledByClinic && (booking.cancelledByPatient ? "Pasien membatalkan reservasi. " : "Reservasi sudah kedaluwarsa. ")}
        Pengembalian yang belum tercatat sebesar {formatRupiah(netReceived)}.
        Catat dana yang sudah dikembalikan pada kuitansi Midtrans.
      </p>}
      {recoveryDeadline ? <p>Periksa dasbor Midtrans dan mutasi rekening. Untuk pembayaran lewat DANA,
        cek juga ID transaksi DANA. Tutup pemeriksaan hanya jika dana belum masuk.</p> :
        deadline && <p>Periksa transaksi di Midtrans dan mutasi rekening. Jika dana belum ditemukan, catat hasilnya sebelum menutup tugas.</p>}
      {!deadline && !expired && netReceived !== booking.totalPrice && <p>Periksa jumlah pengembalian dana pada kuitansi asal.</p>}
      {(booking.expiredDepositState === "CHECK" ||
        (!expired && netReceived === booking.totalPrice && !canClose && booking.paymentGateway === "MIDTRANS")) &&
        <p>Periksa status Midtrans untuk memverifikasi pembayaran ini.</p>}
      {!deadline && <Link href={`/admin/reports?booking=${encodeURIComponent(booking.id)}`} className="ops-detail-trigger">
        Penerimaan dan pengembalian
      </Link>}
      {canClose && <form className="space-y-2" onSubmit={event => { event.preventDefault(); closeReview(); }}>
        <label className="block font-medium">
          Catatan peninjauan
          <textarea className="mt-1 block w-full rounded-lg border border-[var(--nc-line)] px-3 py-2 font-normal"
            value={note} onChange={event => setNote(event.target.value)} rows={3} maxLength={500}
            required disabled={pending} aria-describedby={hintId} />
        </label>
        <p id={hintId}>Catatan wajib diisi, maksimal 500 karakter. {recoveryDeadline
          ? "Saldo dan jadwal tetap. Jika dana masuk kemudian, reservasi muncul lagi di Tinjau pembayaran." : deadline
          ? "Jika tautan sudah dibuat, NexCal mengecek Midtrans sebelum menutup. DP yang masuk tetap ditampilkan untuk ditinjau." : expired
          ? "Seluruh dana sudah dikembalikan. Reservasi tetap dibatalkan setelah peninjauan ditutup."
          : "Setelah ditutup, pembayaran ditandai lunas."}</p>
        <button type="submit" className="ops-primary" disabled={pending || !note.trim()}>
          {pending ? "Menyimpan…" : deadline && cashierMethod ? `Tutup tanpa penerimaan ${deposit ? "DP" : "Midtrans"}`
            : deadline ? "Tutup tanpa penerimaan" : "Tutup peninjauan"}
        </button>
      </form>}
    </>}
  </section>;
}

function BookingDetail({ booking, timeZone, reception, onClose, onRescheduled, onConflict, onTransfer, onSeries, onManageSeries, keepCheckedInDetail, reviewError }: {
  reception: boolean;
  booking: BookingWithService; timeZone: string; onClose: () => void; onRescheduled?: () => void; onTransfer?: () => void;
  onConflict: (bookingId: string | null) => void;
  onSeries?: () => void;
  onManageSeries?: (visit: BookingWithService) => void;
  keepCheckedInDetail?: KeepInDetail;
  reviewError?: string;
}) {
  const visitDay = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone });
  const dayLabel = visitDay.format(booking.startTime);
  const timeLabel = `${formatBookingTime(booking.startTime, timeZone)} – ${formatBookingTime(booking.endTime, timeZone)} ${timeZone}`;
  const reminder = booking.whatsappReminder;
  const reviewFirst = booking.canRequestDepositReview || !!booking.depositReviewRequest ||
    (keepCheckedInDetail && booking.amountReceived > booking.totalPrice);
  const scheduleForm = onRescheduled && booking.canRescheduleAtDesk && (
    <section><h3>Jadwalkan ulang</h3><ReceptionReschedule id={booking.id} startTime={booking.startTime} timeZone={timeZone}
      scheduleRevision={booking.scheduleRevision} scheduleLabel={`${dayLabel}, pukul ${timeLabel}`}
      onConflict={onConflict} onSaved={onRescheduled} /></section>
  );
  return <OperationsDialog label="Detail reservasi" onClose={onClose}>
    <div className="ops-visit">
      <header>
        <div><h2>{booking.patientName}</h2><p>{booking.serviceType.name}{booking.user?.name && ` · ${booking.user.name}`}</p></div>
        <button type="button" className="ops-detail-close" aria-label="Tutup detail reservasi" onClick={onClose}>
          <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m5 5 10 10M15 5 5 15" /></svg>
        </button>
      </header>
      <section className="ops-visit-date">
        <h3>Jadwal kunjungan</h3><strong>{dayLabel}</strong>
        <p>{timeLabel}</p>
        <StatusBadge status={booking.status} />
        {onTransfer && <div><button type="button" className="ops-detail-trigger" onClick={onTransfer}>Alihkan kunjungan</button></div>}
        {reception && (booking.returnVisitServiceId
          ? <div><Link data-return-visit-link="" className="ops-detail-trigger" prefetch={false}
              href={"/?" + new URLSearchParams({ practitioner: booking.user.id, service: booking.returnVisitServiceId })}>
              Pesan kunjungan berikutnya
            </Link></div>
          : <p>{booking.user.deactivatedAt
              ? "Praktisi ini sudah nonaktif. Pilih praktisi lain di portal reservasi untuk kunjungan berikutnya."
              : "Layanan ini sudah tidak tersedia pada praktisi tersebut untuk kunjungan berikutnya."}</p>)}
        {onManageSeries && booking.seriesSourceId && <div><button type="button" className="ops-detail-trigger" aria-haspopup="dialog"
          onClick={() => onManageSeries(booking)}>Kelola seri</button></div>}
        {booking.seriesSummaryIds?.map(sourceId =>
          <SeriesSummaryButton key={sourceId} sourceId={sourceId} timeZone={timeZone} label={
            booking.seriesSummaryIds?.length === 1 ? "Ringkasan seri" :
              sourceId === booking.id ? "Ringkasan seri lanjutan" : "Ringkasan seri asal"
          } />)}
        {onSeries && <div><button type="button" className="ops-detail-trigger" aria-haspopup="dialog"
          onClick={onSeries}>Jadwalkan kunjungan berulang</button></div>}
      </section>
      {!reviewFirst && scheduleForm}
      <section><h3>Pembayaran</h3><PaymentDetails booking={booking} />
        {(reception || keepCheckedInDetail) && <DepositReview booking={booking} timeZone={timeZone} reception={reception} />}
        {keepCheckedInDetail && <MidtransRecovery booking={booking} timeZone={timeZone} />}
        {keepCheckedInDetail && booking.paymentGateway === "MIDTRANS" && (booking.paymentStatus !== "REFUNDED" ||
          (booking.cashierCancellationReview && booking.cashierRefundMethod)) && <>
          {booking.paymentStatus !== "REFUNDED" && <MidtransCheckoutLink booking={booking} keepInDetail={keepCheckedInDetail} />}
          <MidtransStatusCheck key={booking.midtransRecoveryReview?.deadline ?? booking.id}
            booking={booking} keepInDetail={keepCheckedInDetail} />
        </>}
      </section>
      {keepCheckedInDetail && <PaymentReview key={booking.midtransRecoveryReview?.deadline ?? booking.depositReviewRequest?.deadline
        ?? booking.id + "-" + booking.amountReceived}
        booking={booking} timeZone={timeZone} keepInDetail={keepCheckedInDetail} />}
      {reviewError && <div className="mb-3 text-[var(--nc-danger)]" role="alert">{reviewError}</div>}
      {reviewFirst && scheduleForm}
      {!!booking.seriesChanges?.length && <section><h3>Riwayat perubahan seri</h3>
        <ul className="ops-transfer-history">{booking.seriesChanges.map((change, index) => <li key={index}>
          <strong>{change.toStart ? "Jadwal dipindah" : "Kunjungan dibatalkan"}</strong>
          <p>Jadwal asal · {reminderTimestamp(change.fromStart, timeZone)}</p>
          {change.toStart && <p>Jadwal baru · {reminderTimestamp(change.toStart, timeZone)}</p>}
          {change.reason && <p>Alasan · {change.reason}</p>}
          <p>Persetujuan dicatat oleh {change.actorName} · {reminderTimestamp(change.agreedAt, timeZone)}</p>
        </li>)}</ul></section>}
      {booking.transfers.length > 0 && <section><h3>Riwayat pengalihan</h3>
        <ul className="ops-transfer-history">{booking.transfers.map((transfer, index) => <li key={index}>
          <strong>{transfer.fromProviderName} → {transfer.toProviderName}</strong>
          <p>Jadwal asal · {reminderTimestamp(transfer.oldStart, timeZone)}</p>
          <p>Jadwal pengganti · {reminderTimestamp(transfer.newStart, timeZone)}</p>
          <p>{transfer.recordedByName} · {reminderTimestamp(transfer.recordedAt, timeZone)}</p>
          {transfer.patientAgreed && <p>Persetujuan pasien tercatat.</p>}
          {transfer.previousCalendarNeedsReview && <p>Periksa acara pada kalender praktisi sebelumnya.</p>}
        </li>)}</ul></section>}
      {booking.whatsappHandlingEvents && booking.whatsappHandlingEvents.length > 0 &&
        <section><details>
          <summary className="ops-detail-trigger">Penanganan WhatsApp sebelumnya</summary>
          <ul className="ops-transfer-history">{booking.whatsappHandlingEvents.map(event => <li key={event.id}>
            <strong>{event.actorName} {eventLabels[event.action]}</strong>
            <p>{notificationLabel(event.kind)} · {reminderTimestamp(event.at, timeZone)}</p>
          </li>)}</ul>
        </details></section>}
      <section><h3>Pengingat WhatsApp</h3><WhatsAppReminder booking={booking} timeZone={timeZone} />
        {reminder?.lastSentAt && reminder.lastSentFor && +reminder.lastSentFor !== +booking.startTime &&
          <p className="ops-reminder-history">Pengingat sudah terkirim untuk jadwal sebelumnya ({reminderTimestamp(reminder.lastSentFor, timeZone)}).</p>}
      </section>
    </div>
  </OperationsDialog>;
}

const integrationMessages: Record<string, string> = {
  legacy_calendar: "Sesuaikan acara lama di Google Calendar secara manual.",
  calendar_unlinked: "Hubungkan Google Calendar di Pengaturan.",
  calendar_relinked: "Periksa acara di akun Google yang terhubung sebelumnya.",
  delivery_unknown: "Periksa riwayat WhatsApp sebelum menghubungi pasien.",
  invalid_phone: "WhatsApp ditahan. Konfirmasikan nomor pasien.",
  restore_review: "WhatsApp ditahan setelah pemulihan. Periksa riwayat MultiWA.",
  payment_review: "Periksa pembayaran sebelum mengonfirmasi.",
};

function BookingStatus({ booking }: { booking: BookingWithService }) {
  const [working, start] = useTransition();
  const [feedback, setFeedback] = useState("");
  return <div className="ops-booking-status">
    {booking.confirmationRequested && booking.status === "PENDING"
      ? <span className="ops-pill warn">Menyiapkan Google Meet</span> : <StatusBadge status={booking.status} />}
    {booking.lifecycleJobs.map(job => {
      if (job.kind === "skip") return null;
      const channel = job.channel === "calendar" ? "Google Calendar" : "WhatsApp";
      if (job.state === "pending") return <small key={job.channel}>{channel} dalam antrean</small>;
      return <div key={job.channel}>
        <small>{integrationMessages[job.reason ?? ""] ?? `${channel} perlu diperiksa.`}</small>
        {job.handledBy ? <small>Terakhir ditangani {job.handledBy}.</small> : job.state === "failed" && <button type="button" disabled={working} onClick={() => start(async () => {
          const ok = await retryDeliveryAction(booking.id, job.channel, job.followUpId, job.followUpRevision);
          setFeedback(ok ? `${channel} dijadwalkan ulang.` : "Status berubah. Periksa kembali daftar reservasi.");
        })}>Coba lagi {channel}</button>}
      </div>;
    })}
    {feedback && <small role="status">{feedback}</small>}
  </div>;
}

// ============================================================
// Action Menu (per row)
// ============================================================

function ActionMenu({ booking, timeZone, onConflict }: {
  booking: BookingWithService; timeZone: string; onConflict: (bookingId: string | null) => void;
}) {
  const { id: bookingId, status: currentStatus, paymentStatus, totalPrice, amountReceived, dpAmount } = booking;
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const reviewTitleId = useId();
  const [decision, setDecision] = useState<"RECORDED_ONLY" | "CASH_SETTLED" | null>(null);
  const [menuRevision, setMenuRevision] = useState<number | null>(null);
  const [menuTime, setMenuTime] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  const [rejectedRevision, setRejectedRevision] = useState<number | null>(null);
  const open = menuRevision !== null;
  const revisionChanged = open && menuRevision !== booking.scheduleRevision;
  const staleOnServer = open && menuRevision === rejectedRevision;
  const needsScheduleReview = open && (revisionChanged || staleOnServer);
  const [showCancel, setShowCancel] = useState(false);
  const [showSettlement, setShowSettlement] = useState(false);
  const [method, setMethod] = useState<CashierMethod | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [isPending, startTransition] = useTransition();
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const panel = menu.current;
    if (!panel) return;
    // The opening animation scales the panel, so measure its final height.
    void Promise.allSettled(panel.getAnimations().map(animation => animation.finished)).then(() => {
      if (panel.isConnected) panel.scrollIntoView({ block: "nearest" });
    });
  }, [open, actionError, needsScheduleReview, showCancel]);

  const startsAt = booking.startTime.getTime();
  const beforeStart = currentStatus === "CONFIRMED" && menuTime < startsAt;
  useEffect(() => {
    if (!open || needsScheduleReview || !beforeStart) return;
    const refresh = () => setMenuTime(Date.now());
    // Recheck an open menu at the start, including after the device wakes up.
    const timer = window.setTimeout(refresh, Math.min(startsAt - menuTime, 86_400_000));
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [open, needsScheduleReview, beforeStart, startsAt, menuTime]);

  function openCurrentSchedule() {
    setMenuTime(Date.now());
    setMenuRevision(booking.scheduleRevision);
    onConflict(null);
    setShowCancel(false);
    setCancelReason("");
    setActionError(null);
  }

  function closeMenu() {
    setMenuRevision(null);
    onConflict(null);
    setShowCancel(false);
    setCancelReason("");
    setActionError(null);
  }

  const handleAction = (status: string, reason?: string) => {
    if (menuRevision === null || needsScheduleReview || isPending) return;
    setActionError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("bookingId", bookingId);
      fd.set("status", status);
      fd.set("scheduleRevision", String(menuRevision));
      if (reason) fd.set("cancelReason", reason);
      const result = await updateBookingStatus(fd);
      if (result && !result.success && result.error) {
        if (result.scheduleChanged) {
          setRejectedRevision(menuRevision);
          onConflict(bookingId);
          setShowCancel(false);
          setCancelReason("");
          router.refresh();
          return;
        }
        setActionError(result.error);
        return; // keep menu open so admin sees the error
      }
      closeMenu();
    });
  };

  const handleMarkAsPaid = () => {
    if (!method || isPending) return;
    setActionError(null);
    startTransition(async () => {
      try {
        const result = await markAsPaidAction(bookingId, balance, method);
        if (!result.success) {
          setActionError(result.error || "Pelunasan belum tercatat.");
          router.refresh();
          return;
        }
        setShowSettlement(false);
        router.refresh();
      } catch {
        setActionError("Hasil pencatatan belum terkonfirmasi. Periksa laporan sebelum menerima pembayaran lagi.");
      }
    });
  };

  const balance = Math.max(0, totalPrice - amountReceived);
  const canSettle = balance > 0 && ["UNPAID", "PARTIAL", "FAILED"].includes(paymentStatus)
    && ["PENDING", "CONFIRMED", "COMPLETED"].includes(currentStatus);
  const canConfirm = totalPrice === 0 || paymentStatus === "PAID"
    || (paymentStatus === "PARTIAL" && dpAmount > 0 && amountReceived >= dpAmount);
  const canReview = paymentStatus === "REVIEW" && booking.legacyPaymentReview;

  // Tentukan aksi yang tersedia berdasarkan status saat ini
  type Action = { label: string; status: string; className: string; handler?: () => void };
  const paymentActions: Action[] = [];
  const visitActions: Action[] = [];

  if (canSettle) {
    paymentActions.push({
      label: `Catat pelunasan kasir ${formatRupiah(balance)}`, status: "MARK_PAID",
      className: "text-emerald-700 hover:bg-emerald-50", handler: () => {
        closeMenu();
        setMethod(null);
        setShowSettlement(true);
      },
    });
  }
  if (canReview) {
    paymentActions.push({
      label: "Rekonsiliasi pembayaran lama", status: "REVIEW", className: "text-slate-700 hover:bg-slate-50",
    });
  }
  if (currentStatus === "PENDING") {
    visitActions.push(
      ...(!booking.confirmationRequested ? [{ label: "Konfirmasi", status: "CONFIRMED", className: canConfirm ? "text-green-700 hover:bg-green-50" : "text-slate-400 cursor-not-allowed" }] : []),
      { label: "Batalkan", status: "CANCEL_PROMPT", className: "text-red-700 hover:bg-red-50" },
    );
  }
  if (currentStatus === "CONFIRMED") {
    visitActions.push(
      { label: "Tandai Selesai", status: "COMPLETED", className: "text-blue-700 hover:bg-blue-50" },
      { label: "Tidak Hadir", status: "NO_SHOW", className: "text-slate-700 hover:bg-slate-50" },
      { label: "Batalkan", status: "CANCEL_PROMPT", className: "text-red-700 hover:bg-red-50" },
    );
  }

  const actions = needsScheduleReview ? paymentActions : [...paymentActions, ...visitActions];
  if (actions.length === 0 && amountReceived <= 0 && !needsScheduleReview) return null;

  return (
    <div className="relative" data-dialog-host onKeyDown={event => { if (event.key === "Escape" && open) { closeMenu(); event.currentTarget.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus(); } }}>
      {showSettlement && <OperationsDialog label="Pelunasan kasir" onClose={() => setShowSettlement(false)}>
        <div className="ops-visit text-left">
          <header><div><h2>Pelunasan kasir</h2><p>{booking.patientName} · {booking.serviceType.name}</p></div></header>
          <form className="py-4" onSubmit={event => { event.preventDefault(); handleMarkAsPaid(); }}>
            <p className="mb-4">Sisa tagihan <strong>{formatRupiah(balance)}</strong></p>
            <fieldset disabled={isPending}>
              <legend className="mb-2 font-semibold">Metode pelunasan</legend>
              <label className="flex items-center gap-2 py-2"><input type="radio" name="method" required checked={method === "CASH"} onChange={() => setMethod("CASH")} />Tunai</label>
              <label className="flex items-center gap-2 py-2"><input type="radio" name="method" required checked={method === "BANK_TRANSFER"} onChange={() => setMethod("BANK_TRANSFER")} />Transfer bank</label>
            </fieldset>
            {actionError && <p role="alert" className="my-2 text-[var(--ops-danger)]">{actionError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="rounded-lg border px-3 py-2" disabled={isPending} onClick={() => setShowSettlement(false)}>Kembali</button>
              <button type="submit" className="ops-primary" disabled={!method || isPending}>Simpan pelunasan</button>
            </div>
          </form>
        </div>
      </OperationsDialog>}
      {canReview && (
        <dialog ref={reviewDialog} aria-labelledby={reviewTitleId}
          className="m-auto w-[calc(100%_-_2rem)] max-w-sm rounded-xl border border-slate-200 bg-white p-5 text-left text-sm text-slate-800 shadow-xl backdrop:bg-slate-900/40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
          <form onSubmit={(event) => {
            event.preventDefault();
            if (!decision || isPending) return;
            setActionError(null);
            startTransition(async () => {
              const result = await reconcileLegacyPaymentAction(bookingId, decision, amountReceived);
              if (!result.success) {
                setActionError(result.error || "Rekonsiliasi gagal. Silakan coba lagi.");
                setDecision(null);
                router.refresh();
                return;
              }
              reviewDialog.current?.close();
            });
          }}>
            <h2 id={reviewTitleId} className="font-semibold">Rekonsiliasi pembayaran lama</h2>
            <p className="mt-2">{booking.patientName} · {booking.serviceType.name}</p>
            <div className="mt-3"><PaymentDetails booking={booking} /></div>
            <p className="mt-3 text-slate-600 dark:text-slate-400">Periksa bukti kasir dan riwayat Midtrans. Jika transaksi online belum tercatat, pemilik dapat memilih Cek status Midtrans di detail reservasi atau mengirim ulang notifikasi dari Midtrans.</p>
            <fieldset className="mt-4 space-y-2" disabled={isPending}>
              <legend className="mb-2 font-medium">Hasil pemeriksaan bukti</legend>
              <label className="flex items-start gap-2">
                <input className="mt-1" type="radio" name="decision" checked={decision === "RECORDED_ONLY"} onChange={() => setDecision("RECORDED_ONLY")} required />
                Hanya penerimaan tercatat ({formatRupiah(amountReceived)}) yang terbukti.
              </label>
              {balance > 0 && (
                <label className="flex items-start gap-2">
                  <input className="mt-1" type="radio" name="decision" checked={decision === "CASH_SETTLED"} onChange={() => setDecision("CASH_SETTLED")} />
                  Bukti kasir menunjukkan sisa {formatRupiah(balance)} sudah dilunasi sebelumnya.
                </label>
              )}
            </fieldset>
            {actionError && <p role="alert" className="mt-3 text-red-700 dark:text-red-300">{actionError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => reviewDialog.current?.close()} className="rounded-lg border border-slate-200 px-3 py-2">Kembali</button>
              <button type="submit" disabled={!decision || isPending} className="rounded-lg bg-slate-800 px-3 py-2 font-semibold text-white disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900">Simpan hasil</button>
            </div>
          </form>
        </dialog>
      )}
      <button
        type="button"
        aria-label={`Aksi reservasi ${booking.patientName}`}
        aria-expanded={open}
        onClick={open ? closeMenu : openCurrentSchedule}
        className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
      >
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 12.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 18.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z" />
        </svg>
      </button>

      {open && (
        <>
          {/* Backdrop */}
          <div className="fixed inset-0 z-10" onClick={closeMenu} />

          <div ref={menu} className="ops-dropdown absolute right-0 z-20 mt-1 w-64 scroll-mb-4">
            {(visitActions.length > 0 || needsScheduleReview) && <div className="border-b border-[var(--nc-line)] px-4 py-3 text-sm">
              {needsScheduleReview && <p role="alert" className="mb-1 font-semibold">Jadwal reservasi berubah.</p>}
              {staleOnServer && !revisionChanged
                ? <>
                  <p role="status">{isPending ? "Memuat jadwal terbaru…" : "Jadwal terbaru belum tersedia."}</p>
                  {!isPending && <button type="button" className="ops-detail-trigger" onClick={() => startTransition(() => router.refresh())}>
                    Muat ulang jadwal
                  </button>}
                </>
                : <>
                  <p>{new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone }).format(booking.startTime)}</p>
                  <p className="font-semibold">Pukul {formatBookingTime(booking.startTime, timeZone)} – {formatBookingTime(booking.endTime, timeZone)} {timeZone}</p>
                  <p>{booking.user.name}</p>
                  {beforeStart && !needsScheduleReview && !showCancel && (
                    <p className="mt-2 text-xs text-[var(--nc-muted)]">
                      Kunjungan belum dimulai. Selesai dan Tidak Hadir tersedia mulai pukul {formatBookingTime(booking.startTime, timeZone)}.
                    </p>
                  )}
                  {needsScheduleReview && <button type="button" className="ops-detail-trigger" onClick={openCurrentSchedule}>
                    Tinjau jadwal terbaru
                  </button>}
                </>}
            </div>}
            {/* Error Banner */}
            {actionError && (
              <div className="border-b border-red-100 bg-red-50 p-3">
                <p role="alert" className="text-xs font-medium text-red-700">{actionError}</p>
                <button
                  type="button"
                  onClick={() => setActionError(null)}
                  className="mt-1 text-xs text-red-500 underline hover:text-red-700"
                >
                  Tutup
                </button>
              </div>
            )}
            {!showCancel || needsScheduleReview ? (
              <div className="py-1">
                {amountReceived > 0 && <Link href={`/admin/reports?booking=${encodeURIComponent(bookingId)}`}
                  className="block px-4 py-2.5 text-sm font-medium text-[var(--nc-accent)]">
                  Penerimaan dan pengembalian
                </Link>}
                {actions.map((action) => (
                  <button
                    key={action.status}
                    type="button"
                    disabled={isPending || (action.status === "CONFIRMED" && !canConfirm) ||
                      (beforeStart && (action.status === "NO_SHOW" || action.status === "COMPLETED"))}
                    onClick={() => {
                      if (action.status === "CANCEL_PROMPT") {
                        setShowCancel(true);
                      } else if (action.status === "REVIEW") {
                        setDecision(null);
                        closeMenu();
                        reviewDialog.current?.showModal();
                      } else if (action.handler) {
                        action.handler();
                      } else {
                        handleAction(action.status);
                      }
                    }}
                    className={`flex w-full items-center gap-2 px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-50 ${action.className}`}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="p-3">
                <p className="mb-2 text-xs font-semibold text-red-700">Alasan pembatalan</p>
                <textarea aria-label="Alasan pembatalan"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className="mb-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700 outline-none focus:border-red-300 focus:ring-1 focus:ring-red-100 resize-none"
                  rows={2}
                  placeholder="Opsional. Pasien bisa membaca alasan ini."
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCancel(false)}
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Kembali
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => handleAction("CANCELLED", cancelReason)}
                    className="flex-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {isPending ? "..." : "Batalkan"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ============================================================
// Filter Bar
// ============================================================

export function BookingFilters({
  currentStatus,
  currentSearch,
  reviewOnly,
  missingCheckout,
  reminderAttention,
  currentDay,
  inactiveUpcoming,
}: {
  currentStatus: string;
  currentSearch: string;
  reviewOnly: boolean;
  missingCheckout?: boolean;
  reminderAttention: boolean;
  currentDay: VisitDayFilter;
  inactiveUpcoming: boolean;
}) {
  const statuses = [
    { value: "ALL", label: "Semua status" },
    { value: "PENDING", label: "Menunggu" },
    { value: "CONFIRMED", label: "Dikonfirmasi" },
    { value: "COMPLETED", label: "Selesai" },
    { value: "CANCELLED", label: "Dibatalkan" },
    { value: "NO_SHOW", label: "Tidak Hadir" },
  ];

  return (
    <form method="GET" className="ops-search" role="search">
      {inactiveUpcoming && <input type="hidden" name="provider" value="inactive" />}
      {/* Search */}
      <div className="relative flex-1">
        <svg className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
        </svg>
        <input
          name="search" aria-label="Cari nama atau nomor WhatsApp"
          type="search"
          defaultValue={currentSearch}
          placeholder="Cari nama atau nomor WhatsApp"
          className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-4 text-sm text-slate-700 outline-none transition-all focus:border-blue-400 focus:ring-2 focus:ring-blue-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:ring-blue-900/30"
        />
      </div>

      <select name="day" aria-label="Hari kunjungan" defaultValue={currentDay} className="rounded-xl border px-4 py-2.5 text-sm">
        <option value="all">Semua tanggal</option>
        <option value="today">Hari ini</option>
        <option value="tomorrow">Besok</option>
        <option value="next-two-days">Hari ini dan besok</option>
      </select>

      {/* Status Filter */}
      <select
        name="status" aria-label="Status reservasi"
        defaultValue={currentStatus}
        className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-700 outline-none transition-all focus:border-blue-400 focus:ring-2 focus:ring-blue-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
      >
        {statuses.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>

      <div className="ops-followup-filters">
        <label className="ops-review-filter">
          <input type="checkbox" name="payment" value="REVIEW" defaultChecked={reviewOnly} />
          Pembayaran perlu ditinjau
        </label>
        {missingCheckout !== undefined && <label className="ops-review-filter">
          <input type="checkbox" name="checkout" value="missing" defaultChecked={missingCheckout} />
          Tautan pembayaran belum tersedia
        </label>}
        <label className="ops-review-filter">
          <input type="checkbox" name="reminder" value="attention" defaultChecked={reminderAttention} />
          Pengingat perlu diperiksa
        </label>
      </div>
      <button
        type="submit"
        className="ops-primary"
      >
        Filter
      </button>
    </form>
  );
}

// ============================================================
// Booking Table
// ============================================================

export function BookingTable({ bookings, role, timeZone, reminderAttention, missingCheckout, initialVisitId }: {
  initialVisitId?: string;
  bookings: BookingWithService[]; role: string; timeZone: string; reminderAttention: boolean; missingCheckout: boolean;
}) {
  const router = useRouter();
  const reception = role === "RECEPTIONIST";
  const canManageSchedule = reception || role === "OWNER";
  const [notice, setNotice] = useState("");
  const [conflictedId, setConflictedId] = useState<string | null>(null);
  const listNotice = conflictedId && !bookings.some(b => b.id === conflictedId)
    ? "Jadwal reservasi berubah dan kunjungan tersebut sudah di luar daftar ini. Periksa filter dan cari kembali reservasinya."
    : notice;
  const [detail, setDetail] = useState<{ id: string; checked?: BookingWithService; reviewError?: string } | null>(
    initialVisitId ? { id: initialVisitId } : null,
  );
  const [transferId, setTransferId] = useState<string | null>(null);
  const [series, setSeries] = useState<BookingWithService | null>(null);
  const [managing, setManaging] = useState<BookingWithService | null>(null);
  // Payment updates can move the open booking out of a filtered list.
  const selected = detail && (bookings.find(b => b.id === detail.id) ?? (role === "OWNER" ? detail.checked : undefined));
  const reviewError = detail?.reviewError;
  function keepCheckedInDetail(row: BookingWithService | string, reviewError?: string) {
    // Keep the fresh receipt even when it prevents closure. A stale tab sends only the ID.
    const id = typeof row === "string" ? row : row.id;
    const checked = typeof row === "string" ? undefined : row;
    setDetail(current => current?.id === id ? { id, checked, reviewError } : current);
  }
  const transfer = canManageSchedule && bookings.find(b => b.id === transferId && b.canTransferAtDesk);
  function cancellationNote(booking: BookingWithService) {
    if (booking.paymentStatus === "REFUNDED") return "Dana sudah dikembalikan. Reservasi tetap dibatalkan.";
    if (role === "OWNER" && booking.status === "CANCELLED" && booking.canRetryMidtransCheckout) {
      return "Batas pembayaran sudah lewat. NexCal akan memeriksa ketersediaan jadwal saat tautan dibuat ulang.";
    }
    return booking.cancelReason;
  }
  function scheduleAction(booking: BookingWithService) {
    if (!canManageSchedule) return null;
    if (booking.canRescheduleAtDesk) return <button type="button" className="ops-detail-trigger" aria-haspopup="dialog"
      aria-label={`Jadwalkan ulang ${booking.patientName}`} onClick={() => setDetail({ id: booking.id })}>Jadwalkan ulang</button>;
    return booking.canTransferAtDesk && <button type="button" className="ops-detail-trigger"
      aria-label={`Alihkan kunjungan ${booking.patientName}`} aria-haspopup="dialog" onClick={() => setTransferId(booking.id)}>Alihkan kunjungan</button>;
  }
  const waiting = bookings.some(b => b.lifecycleJobs.some(j => j.state === "pending") ||
    b.midtransRecoveryChecks?.some(check => check.outcome === "CHECKING"))
    || selected?.whatsappReminder?.status === "SENDING" || selected?.whatsappReminder?.status === "SCHEDULED";
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 15000);
    return () => window.clearInterval(timer);
  }, [waiting, router]);
  if (bookings.length === 0 && !selected && !series && !managing) {
    if (initialVisitId !== undefined) return <p className="ops-empty">Reservasi tidak tersedia. Periksa jadwal terbaru.</p>;
    if (missingCheckout) return <div className="ops-empty">
      <p>Tidak ada reservasi yang memerlukan tautan pembayaran untuk filter ini.</p>
      <Link className="ops-detail-trigger" href="/admin/bookings">Semua reservasi</Link>
    </div>;
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-200 py-16 dark:border-slate-700">
        {reviewError && <p role="alert" className="ops-notice">{reviewError}</p>}
        {listNotice && <p role="status" className="ops-notice">{listNotice}</p>}
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-50 dark:bg-slate-800">
          <svg className="h-7 w-7 text-slate-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5m6 4.125l2.25 2.25m0 0l2.25 2.25M12 13.875l2.25-2.25M12 13.875l-2.25 2.25M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" />
          </svg>
        </div>
        <p className="mt-4 text-sm font-medium text-slate-600 dark:text-slate-400">Tidak ada reservasi ditemukan</p>
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">Coba ubah filter pencarian Anda.</p>
      </div>
    );
  }

  return (
    <div className="ops-booking-list">
      {!selected && reviewError && <p role="alert" className="ops-sheet-head">{reviewError}</p>}
      {listNotice && <p role="status" className="ops-sheet-head">{listNotice}</p>}
      <table className="ops-booking-table">
        <thead><tr>
          <th scope="col">Pasien &amp; layanan</th>
          <th scope="col">Jadwal kunjungan</th>
          <th scope="col">Status</th>
          <th scope="col">Pembayaran</th>
          <th scope="col"><span className="sr-only">Aksi reservasi</span></th>
        </tr></thead>
        <tbody>
          {bookings.map(b => (
            <tr key={b.id}>
              <td>
                <button className="ops-detail-trigger" aria-label={`Detail reservasi ${b.patientName}`} aria-haspopup="dialog"
                  onClick={() => setDetail({ id: b.id })}>{b.patientName}</button><p>{b.patientPhone}</p>
                <span className="ops-service-mark"><i aria-hidden="true" style={{backgroundColor: b.serviceType.color || "var(--nc-accent)"}} />{b.serviceType.name}</span>
              </td>
              <td>
                <strong>{format(fromDatabaseDate(b.date), "EEE, d MMM yyyy", {locale: idLocale})}</strong>
                <p>{formatBookingTime(b.startTime, timeZone)} – {formatBookingTime(b.endTime, timeZone)} {timeZone}</p>
                {canManageSchedule && b.user?.name && <p>{b.user.name}{b.user.deactivatedAt && " · Nonaktif"}</p>}
              </td>
              <td>
                {reception ? <StatusBadge status={b.status} /> : <BookingStatus booking={b} />}
                {b.cancelReason && <p className="text-red-600">{cancellationNote(b)}</p>}
                {reminderAttention && <div className="ops-reminder-result"><WhatsAppReminder booking={b} timeZone={timeZone} /></div>}
              </td>
              <td className="text-xs"><PaymentDetails booking={b} /></td>
              <td>{scheduleAction(b)}{!reception && <ActionMenu booking={b} timeZone={timeZone} onConflict={setConflictedId} />}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Mobile Cards */}
      <div className="ops-booking-cards">
        {bookings.map((b) => (
          <div key={b.id} className="p-4">
            <div className="flex items-start justify-between">
              <div>
                <button type="button" className="ops-detail-trigger" aria-label={`Detail reservasi ${b.patientName}`} aria-haspopup="dialog" onClick={() => setDetail({ id: b.id })}>
                  {b.patientName}
                </button>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{b.patientPhone}</p>
              </div>
              <div className="flex items-center gap-2">
                {reception ? <StatusBadge status={b.status} /> : <BookingStatus booking={b} />}
                {!reception && <ActionMenu booking={b} timeZone={timeZone} onConflict={setConflictedId} />}
              </div>
            </div>
            {scheduleAction(b)}
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
              <div className="flex items-center gap-1">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: b.serviceType.color || "var(--nc-accent)" }}
                />
                {b.serviceType.name}
              </div>
              <span className="text-slate-300">•</span>
              {canManageSchedule && b.user?.name && (
                <>
                  <span className="text-blue-600 font-medium">{b.user.name}{b.user.deactivatedAt && " · Nonaktif"}</span>
                  <span className="text-slate-300">•</span>
                </>
              )}
              <span>
                {format(fromDatabaseDate(b.date), "d MMM", { locale: idLocale })}, {formatBookingTime(b.startTime, timeZone)} {timeZone}
              </span>
            </div>
            {reminderAttention && <div className="ops-reminder-result"><WhatsAppReminder booking={b} timeZone={timeZone} /></div>}
            <div className="mt-3 border-t border-slate-100 pt-2 text-xs dark:border-slate-800">
              <PaymentDetails booking={b} />
            </div>
            {b.cancelReason && (
              <p className="mt-1.5 text-xs text-red-500 italic">{cancellationNote(b)}</p>
            )}
          </div>
        ))}
      </div>
      {canManageSchedule && series && <BookingSeriesDialog key={series.id} booking={series} timeZone={timeZone}
        renderDetail={(visit, close) => !managing && <BookingDetail booking={visit} timeZone={timeZone}
          reception={false} onConflict={setConflictedId} onClose={close} onManageSeries={setManaging} />}
        onClose={() => setSeries(null)} onSaved={count => {
          setNotice(`${count} kunjungan baru untuk ${series.patientName} tersimpan.`); setSeries(null); router.refresh();
        }} />}
      {transfer && <BookingTransferDialog key={transfer.id} booking={transfer} timeZone={timeZone} onClose={() => setTransferId(null)} onSaved={providerName => {
        setNotice(`Kunjungan ${transfer.patientName} dialihkan ke ${providerName}.`); setTransferId(null); router.refresh();
      }} />}
      {selected && !managing && <BookingDetail key={selected.id} booking={selected} timeZone={timeZone} reception={reception} onConflict={setConflictedId} onClose={() => {
        setDetail(null);
        if (!bookings.some(b => b.id === selected.id)) {
          requestAnimationFrame(() => document.getElementById("booking-list-title")?.focus());
        }
      }}
        keepCheckedInDetail={role === "OWNER" ? keepCheckedInDetail : undefined} reviewError={reviewError}
        onManageSeries={canManageSchedule ? setManaging : undefined}
        onSeries={canManageSchedule && selected.series ? () => { setSeries(selected); setDetail(null); } : undefined}
        onTransfer={canManageSchedule && selected.canTransferAtDesk ? () => { setTransferId(selected.id); setDetail(null); } : undefined} onRescheduled={canManageSchedule ? () => {
        setNotice(`Jadwal kunjungan ${selected.patientName} telah diperbarui.`); setDetail(null); router.refresh();
      } : undefined} />}
      {canManageSchedule && managing?.seriesSourceId && <SeriesManagementDialog key={managing.id}
        booking={managing} sourceId={managing.seriesSourceId} timeZone={timeZone}
        onClose={() => setManaging(null)} onSaved={message => {
          setNotice(message); setDetail(null); setSeries(null); setConflictedId(null); router.refresh();
        }}
        renderDetail={(visit, close, saved, changed) => <BookingDetail booking={visit} timeZone={timeZone}
          reception={false} onConflict={changed} onClose={close} onRescheduled={saved} />} />}
    </div>
  );
}
