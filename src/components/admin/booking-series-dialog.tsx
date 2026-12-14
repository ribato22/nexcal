"use client";

import { useState, useTransition } from "react";
import { format, parseISO } from "date-fns";
import { id } from "date-fns/locale";
import type { BookingWithService } from "@/actions/admin-bookings";
import { createBookingSeries, previewBookingSeries } from "@/actions/booking-series";
import { formatRupiah } from "@/components/booking/payment-details";
import { formatBookingTime } from "@/lib/booking-date";
import { MAX_SERIES_WEEKS } from "@/lib/booking-series";
import { OperationsDialog } from "./operations-dialog";

type Preview = Extract<Awaited<ReturnType<typeof previewBookingSeries>>, { success: true }>;
const availability = { busy: "Tidak tersedia", booked: "Sudah dijadwalkan", available: "Tersedia" };

export function BookingSeriesDialog({ booking, timeZone, onClose, onSaved }: {
  booking: BookingWithService;
  timeZone: string;
  onClose: () => void;
  onSaved: (count: number) => void;
}) {
  const [firstDate, setFirstDate] = useState(booking.series?.firstDate ?? "");
  const [count, setCount] = useState(4);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState("");
  const [checking, startCheck] = useTransition();
  const [saving, startSave] = useTransition();
  const pending = checking || saving;
  const plan = { bookingId: booking.id, serviceTypeId: booking.returnVisitServiceId,
    scheduleRevision: booking.scheduleRevision, sourceVersion: booking.series?.sourceVersion, firstDate, count };
  const available = preview?.days.some(day => day.status === "available");

  function reset(message = "") {
    setAgreed(false);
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
        const result = await createBookingSeries({ ...plan, selectedDates: selected, quote: preview.quote, patientAgreed: agreed });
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
            {preview.days.map(({ date, status }) =>
              <label key={date} className={`ops-transfer-consent flex min-h-11 items-center gap-2.5 border-b border-[var(--nc-line)] py-2 ${status === "available" ? "cursor-pointer" : "text-[var(--nc-muted)]"}`}>
                <input type="checkbox" checked={selected.includes(date)} disabled={status !== "available"} onChange={e => {
                  setAgreed(false);
                  setSelected(e.target.checked ? [...selected, date] : selected.filter(value => value !== date));
                }} />
                <time dateTime={date} className="tabular-nums">{format(parseISO(date), "EEE, d MMM yyyy", { locale: id })}</time>
                <span className={`ml-auto text-right text-xs ${status === "available" ? "text-[var(--ops-positive)]" : ""}`}>{availability[status]}</span>
              </label>)}
          </fieldset>
          {!available ? <p role="status">Semua tanggal tidak tersedia. Pilih tanggal pertama yang lain.</p> : <>
            <div aria-live="polite">
              <strong>{preview.quote.price ? formatRupiah(preview.quote.price) : "Gratis"} per kunjungan · {preview.quote.duration} menit</strong>
              <p>{preview.quote.price > 0 && "Bayar di kasir pada tiap kunjungan. "}Jadwal dan pembayaran awal tetap sama.</p>
            </div>
            <label className="ops-transfer-consent">
              <input type="checkbox" required checked={agreed} disabled={pending || !selected.length} onChange={e => setAgreed(e.target.checked)} />
              Pasien menyetujui tanggal dan biaya setiap kunjungan.
            </label>
            <button type="submit" className="ops-primary" disabled={pending || !agreed || !selected.length}>
              {saving ? "Menyimpan…" : selected.length ? `Simpan ${selected.length} kunjungan` : "Pilih tanggal dahulu"}
            </button>
          </>}
        </form>
      </section>}
    </div>
  </OperationsDialog>;
}
