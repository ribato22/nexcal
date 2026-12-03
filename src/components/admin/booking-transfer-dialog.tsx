"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { BookingWithService } from "@/actions/admin-bookings";
import { getTransferOptions, getTransferTimes, transferBooking } from "@/actions/booking-transfer";
import { newRequestId } from "@/lib/client-request-id";
import { PaymentDetails } from "@/components/booking/payment-details";
import { OperationsDialog } from "./operations-dialog";

export function BookingTransferDialog({ booking, timeZone, onClose, onSaved }: {
  booking: BookingWithService; timeZone: string; onClose: () => void; onSaved: (provider: string) => void;
}) {
  const displayedStart = booking.startTime.toISOString();
  const clinicDate = new Intl.DateTimeFormat("sv-SE", { timeZone });
  const [date, setDate] = useState(clinicDate.format(booking.startTime));
  const [serviceId, setServiceId] = useState("");
  const [time, setTime] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [providers, setProviders] = useState<Awaited<ReturnType<typeof getTransferOptions>> | null>(null);
  const [slots, setSlots] = useState<Awaited<ReturnType<typeof getTransferTimes>> | null>(null);
  const [providerAttempt, setProviderAttempt] = useState(0);
  const [slotAttempt, setSlotAttempt] = useState(0);
  const [saveError, setSaveError] = useState("");
  const [saving, startSaving] = useTransition();
  const requestId = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    getTransferOptions(booking.id, displayedStart).then(result => {
      if (active) setProviders(result);
    }).catch(() => {
      if (active) setProviders({ options: [], error: "Daftar praktisi belum dapat dimuat." });
    });
    return () => { active = false; };
  }, [booking.id, displayedStart, providerAttempt]);

  useEffect(() => {
    if (!serviceId || !date) return;
    let active = true;
    getTransferTimes(booking.id, displayedStart, serviceId, date).then(result => {
      if (active) setSlots(result);
    }).catch(() => {
      if (active) setSlots({ times: [], error: "Jam kunjungan belum dapat dimuat." });
    });
    return () => { active = false; };
  }, [booking.id, displayedStart, serviceId, date, slotAttempt]);

  function clearChoice() {
    requestId.current = null;
    setTime("");
    setAgreed(false);
    setSaveError("");
    setSlots(null);
  }
  const providerName = providers?.options.find(option => option.serviceId === serviceId)?.providerName;
  const dateTime = new Intl.DateTimeFormat("id-ID", { timeZone, dateStyle: "long", timeStyle: "short" });
  const loadingTimes = Boolean(serviceId && date && !slots);
  return <OperationsDialog label="Alihkan kunjungan" onClose={onClose}>
    <div className="ops-visit ops-transfer">
      <header>
        <div><h2>Alihkan kunjungan</h2><p>{booking.patientName} · {booking.serviceType.name}</p></div>
        <button type="button" className="ops-detail-close" onClick={onClose} aria-label="Tutup pengalihan">✕</button>
      </header>
      <section><h3>Jadwal asal</h3><strong>{booking.user.name}</strong><p>{dateTime.format(booking.startTime)} {timeZone}</p></section>
      <section>
        <form onSubmit={event => {
          event.preventDefault();
          if (!serviceId || !time || !agreed || !providerName || saving) return;
          requestId.current ??= newRequestId();
          const input = { bookingId: booking.id, displayedProviderId: booking.user.id, displayedStart, serviceId, date,
            time, patientAgreed: agreed, requestId: requestId.current };
          startSaving(async () => {
            try {
              const result = await transferBooking(input);
              if (result.success) return onSaved(providerName);
              clearChoice();
              setSaveError(result.error ?? "Pengalihan belum dapat disimpan.");
              setSlotAttempt(attempt => attempt + 1);
            } catch {
              setSaveError("Hasil pengalihan belum diterima. Periksa koneksi lalu coba simpan kembali.");
            }
          });
        }}>
          <div className="ops-transfer-field">
            <label htmlFor="transfer-provider">Praktisi pengganti</label>
            <select id="transfer-provider" required value={serviceId} disabled={saving || !providers?.options.length} onChange={event => {
              clearChoice(); setServiceId(event.target.value);
            }}>
              <option value="">{providers ? "Pilih praktisi" : "Memuat praktisi…"}</option>
              {providers?.options.map(option => <option key={option.serviceId} value={option.serviceId}>{option.providerName}</option>)}
            </select>
          </div>
          {providers?.error && <p role="status">{providers.error} <button type="button" className="ops-detail-trigger" onClick={() => {
            setProviders(null); setProviderAttempt(attempt => attempt + 1);
          }}>Muat ulang praktisi</button></p>}
          {providers && !providers.error && !providers.options.length && <p role="status">Belum ada praktisi aktif dengan layanan dan tarif yang sesuai.</p>}
          <div className="ops-transfer-schedule">
            <div className="ops-transfer-field">
              <label htmlFor="transfer-date">Tanggal kunjungan</label>
              <input id="transfer-date" required type="date" min={clinicDate.format(new Date())} value={date} disabled={!serviceId || saving} onChange={event => {
                clearChoice(); setDate(event.target.value);
              }} />
            </div>
            <div className="ops-transfer-field">
              <label htmlFor="transfer-time">Jam kunjungan</label>
              <select id="transfer-time" required value={time} disabled={saving || !slots?.times.length} onChange={event => {
                requestId.current = null; setAgreed(false); setSaveError(""); setTime(event.target.value);
              }}>
                <option value="">{loadingTimes ? "Memuat jam…" : "Pilih jam"}</option>
                {slots?.times.map(slot => <option key={slot} value={slot}>{slot}</option>)}
              </select>
            </div>
          </div>
          {slots?.error && <p role="status">{slots.error} <button type="button" className="ops-detail-trigger" onClick={() => {
            clearChoice(); setSlotAttempt(attempt => attempt + 1);
          }}>Muat ulang jam</button></p>}
          {slots && !slots.error && !slots.times.length && <p role="status">Tidak ada jam kosong pada tanggal ini. Pilih tanggal atau praktisi lain.</p>}
          <div className="ops-transfer-payment"><h3>Pembayaran reservasi ini</h3><PaymentDetails booking={booking} /></div>
          <label className="ops-transfer-consent"><input type="checkbox" required checked={agreed} disabled={!time || saving}
            onChange={event => setAgreed(event.target.checked)} />
            Pasien menyetujui praktisi dan jadwal pengganti.
          </label>
          {saveError && <p role="alert" className="ops-notice danger">{saveError}</p>}
          <button type="submit" className="ops-primary" disabled={saving || !time || !agreed}>{saving ? "Menyimpan…" : "Simpan pengalihan"}</button>
        </form>
      </section>
    </div>
  </OperationsDialog>;
}
