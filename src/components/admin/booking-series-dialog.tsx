"use client";

import { useState, useTransition, type ReactNode } from "react";
import { format, parseISO } from "date-fns";
import { id } from "date-fns/locale";
import { getSeriesVisitDetail, type BookingWithService } from "@/actions/admin-bookings";
import { createBookingSeries, previewBookingSeries } from "@/actions/booking-series";
import { formatRupiah, paymentLabels } from "@/components/booking/payment-details";
import { formatBookingTime } from "@/lib/booking-date";
import { MAX_SERIES_WEEKS } from "@/lib/booking-series";
import { OperationsDialog } from "./operations-dialog";

type Preview = Extract<Awaited<ReturnType<typeof previewBookingSeries>>, { success: true }>;
const availability = { busy: "Tidak tersedia", available: "Tersedia" };
const visitLabels = {
  PENDING: "Menunggu konfirmasi", CONFIRMED: "Terjadwal", CANCELLED: "Dibatalkan",
  COMPLETED: "Selesai", NO_SHOW: "Tidak hadir",
};

export function BookingSeriesDialog({ booking, timeZone, onClose, onSaved, renderDetail }: {
  booking: BookingWithService;
  timeZone: string;
  onClose: () => void;
  onSaved: (count: number) => void;
  renderDetail: (visit: BookingWithService, close: () => void) => ReactNode;
}) {
  const [firstDate, setFirstDate] = useState(booking.series?.firstDate ?? "");
  const [count, setCount] = useState(4);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [reminderAgreed, setReminderAgreed] = useState(false);
  const [error, setError] = useState("");
  const [checking, startCheck] = useTransition();
  const [saving, startSave] = useTransition();
  const [detail, setDetail] = useState<BookingWithService | null>(null);
  const [opening, startOpen] = useTransition();
  const pending = checking || saving || opening;
  const plan = { bookingId: booking.id, serviceTypeId: booking.returnVisitServiceId,
    scheduleRevision: booking.scheduleRevision, sourceVersion: booking.series?.sourceVersion, firstDate, count };
  const available = preview?.days.some(day => day.status === "available");
  const offer = preview?.reminders === "invalid-phone" ? null : preview?.reminders;
  const reminderDates = offer?.dates.filter(date => selected.includes(date)) ?? [];
  const tooLate = offer ? selected.filter(date => !offer.dates.includes(date)) : [];

  function openVisit(id: string) {
    setError("");
    startOpen(async () => {
      try {
        const visit = await getSeriesVisitDetail(booking.id, id);
        if (visit) setDetail(visit);
        else reset("Kunjungan tidak tersedia. Periksa jadwal kembali.");
      } catch {
        setError("Detail belum dapat dimuat. Periksa koneksi lalu coba lagi.");
      }
    });
  }

  function reset(message = "") {
    setAgreed(false);
    setReminderAgreed(false);
    setSelected([]);
    setPreview(null);
    setError(message);
  }

  function check() {
    reset();
    startCheck(async () => {
      try {
        const result = await previewBookingSeries(plan);
        if (!result.success) return setError(result.error);
        setPreview(result);
        setSelected(result.days.filter(day => day.status === "available").map(day => day.date));
      } catch {
        setError("Jadwal belum dapat dimuat. Periksa koneksi lalu coba lagi.");
      }
    });
  }

  function save() {
    if (!preview || !agreed || !selected.length || pending) return;
    startSave(async () => {
      try {
        const result = await createBookingSeries({
          ...plan, selectedDates: selected, quote: preview.quote, patientAgreed: agreed,
          reminderConsent: offer && reminderAgreed
            ? { patientAgreed: true, organizationId: offer.organizationId, dates: reminderDates }
            : undefined,
        });
        if (!result.success) return reset(result.error);
        onSaved(result.dates.length);
      } catch {
        reset("Hasil penyimpanan belum diterima. Periksa daftar reservasi sebelum mencoba lagi.");
      }
    });
  }

  return <OperationsDialog label="Kunjungan berulang" onClose={onClose}>
    <div className="ops-visit ops-transfer">
      <header>
        <div><h2>Kunjungan berulang</h2><p>{booking.patientName} · {preview?.quote.providerName ?? booking.user.name}</p></div>
        <button type="button" className="ops-detail-close" onClick={onClose} aria-label="Tutup kunjungan berulang">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      <section>
        <form onSubmit={event => { event.preventDefault(); if (!pending) check(); }}>
          <p><strong>{preview?.quote.name ?? booking.serviceType.name}</strong> setiap minggu pukul{" "}
            {formatBookingTime(booking.startTime, timeZone)} ({timeZone}).</p>
          <div className="ops-transfer-schedule">
            <label className="ops-transfer-field">Tanggal pertama
              <input type="date" required min={booking.series?.earliest} value={firstDate} disabled={pending}
                onChange={e => { reset(); setFirstDate(e.target.value); }} />
            </label>
            <label className="ops-transfer-field">Jumlah minggu
              <select value={count} disabled={pending} onChange={e => { reset(); setCount(Number(e.target.value)); }}>
                {Array.from({ length: MAX_SERIES_WEEKS - 1 }, (_, i) => <option key={i} value={i + 2}>{i + 2}</option>)}
              </select>
            </label>
          </div>
          <button type="submit" className={preview ? "ops-detail-trigger justify-self-start" : "ops-primary"} disabled={pending || !firstDate}>
            {checking ? "Memeriksa jadwal…" : "Periksa jadwal"}
          </button>
        </form>
        {error && <div className="ops-notice danger mt-3" role="alert">{error}</div>}
      </section>
      {preview && <section>
        <form onSubmit={event => { event.preventDefault(); save(); }}>
          <fieldset disabled={pending} className="min-w-0">
            <legend className="mb-1 font-semibold">Pilih tanggal</legend>
            {preview.days.map(({ date, status, visit }) => {
              const label = format(parseISO(date), "EEE, d MMM yyyy", { locale: id });
              if (visit) {
                const moved = visit.date !== date || visit.time !== preview.startTime;
                const changedService = visit.providerName !== preview.quote.providerName || visit.serviceName !== preview.quote.name;
                const cancelled = visit.status === "CANCELLED";
                const payment = cancelled && visit.paymentStatus === "UNPAID" ? null
                  : visit.totalPrice ? paymentLabels[visit.paymentStatus] : "Gratis";
                return <div key={date} className="border-b border-[var(--nc-line)]">
                  <div className="flex flex-wrap items-center justify-between gap-x-2">
                    <button type="button" className="ops-detail-trigger tabular-nums" aria-haspopup="dialog"
                      aria-label={"Detail kunjungan " + label} onClick={() => openVisit(visit.id)}>
                      <time dateTime={date}>{label}</time>
                    </button>
                    <span className={`text-xs font-medium ${cancelled ? "text-[var(--nc-danger)]" : ""}`}>
                      {moved && visit.status === "CONFIRMED" ? "Dipindah" : visitLabels[visit.status]}{payment && " · " + payment}
                    </span>
                  </div>
                  {moved && <p className="pb-2 tabular-nums">
                    {cancelled ? "Jadwal terakhir" : "Jadwal baru"}{" "}
                    <time dateTime={visit.date + "T" + visit.time}>{format(parseISO(visit.date), "d MMM yyyy", { locale: id })}, {visit.time}</time>
                  </p>}
                  {changedService && <p className="pb-2 [overflow-wrap:anywhere]">{visit.serviceName} · {visit.providerName}</p>}
                </div>;
              }
              return <label key={date} className={`ops-transfer-consent flex min-h-11 items-center gap-2.5 border-b border-[var(--nc-line)] py-2 ${status === "available" ? "cursor-pointer" : "text-[var(--nc-muted)]"}`}>
                <input type="checkbox" checked={selected.includes(date)} disabled={status !== "available"} onChange={e => {
                  setAgreed(false);
                  setReminderAgreed(false);
                  setSelected(e.target.checked ? [...selected, date] : selected.filter(value => value !== date));
                }} />
                <time dateTime={date} className="tabular-nums">{label}</time>
                <span className={`ml-auto text-right text-xs ${status === "available" ? "text-[var(--ops-positive)]" : ""}`}>{availability[status]}</span>
              </label>;
            })}
          </fieldset>
          {opening && <p role="status">Memuat detail kunjungan…</p>}
          {!available ? <p role="status">Tidak ada tanggal yang bisa ditambahkan. Pilih tanggal pertama yang lain.</p> : <>
            <div aria-live="polite">
              <strong>{preview.quote.price ? formatRupiah(preview.quote.price) : "Gratis"} per kunjungan · {preview.quote.duration} menit</strong>
              <p>{preview.quote.price > 0 && "Bayar di kasir pada tiap kunjungan. "}Jadwal dan pembayaran awal tetap sama.</p>
            </div>
            <label className="ops-transfer-consent">
              <input type="checkbox" required checked={agreed} disabled={pending || !selected.length} onChange={e => setAgreed(e.target.checked)} />
              Pasien menyetujui tanggal dan biaya setiap kunjungan.
            </label>
            {preview.reminders === "invalid-phone" && selected.length > 0 && <p role="status">
              Nomor pasien tidak valid untuk pengingat WhatsApp. Kunjungan tetap bisa disimpan.
            </p>}
            {tooLate.length > 0 && <p role="status">
              Tanpa pengingat WhatsApp pada {tooLate.map(date => format(parseISO(date), "d MMM yyyy", { locale: id })).join(", ")} karena kurang dari 24 jam lagi.
            </p>}
            {reminderDates.length > 0 && <label className="ops-transfer-consent">
              <input type="checkbox" checked={reminderAgreed} disabled={pending} onChange={e => setReminderAgreed(e.target.checked)} />
              <span>Pasien setuju menerima pengingat WhatsApp untuk {reminderDates.length} kunjungan.
                <small className="mt-1 block text-[var(--nc-muted)]">
                  Opsional. Dikirim ke nomor berakhiran {booking.patientPhone.replace(/\D/g, "").slice(-4)}, 24 jam sebelum setiap kunjungan.
                </small>
              </span>
            </label>}
            <button type="submit" className="ops-primary" disabled={pending || !agreed || !selected.length}>
              {saving ? "Menyimpan…" : selected.length ? `Simpan ${selected.length} kunjungan` : "Pilih tanggal dahulu"}
            </button>
          </>}
        </form>
      </section>}
    </div>
    {detail && renderDetail(detail, () => setDetail(null))}
  </OperationsDialog>;
}
