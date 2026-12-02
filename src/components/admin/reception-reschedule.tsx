"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { getReceptionTimes, rescheduleBookingAtDesk } from "@/actions/booking-manage";

export function ReceptionReschedule({ id, startTime, timeZone, onSaved }: {
  id: string; startTime: Date; timeZone: string; onSaved: () => void;
}) {
  const field = useId();
  const displayedStart = startTime.toISOString();
  const clinicDate = new Intl.DateTimeFormat("sv-SE", { timeZone });
  const [date, setDate] = useState(clinicDate.format(startTime));
  const [time, setTime] = useState("");
  const [choices, setChoices] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, startSave] = useTransition();

  useEffect(() => {
    let live = true;
    if (!date) return;
    getReceptionTimes(id, displayedStart, date).then(result => {
      if (!live) return;
      setChoices(result.times);
      setError(result.error ?? (result.times.length ? "" : "Tidak ada jam tersedia pada tanggal ini."));
      setLoading(false);
    }).catch(() => {
      if (live) { setLoading(false); setError("Jam belum dapat dimuat. Coba lagi."); }
    });
    return () => { live = false; };
  }, [id, displayedStart, date, attempt]);

  return <form className="ops-desk-reschedule" onSubmit={event => {
    event.preventDefault();
    if (!date || !time || saving) return;
    startSave(async () => {
      try {
        const result = await rescheduleBookingAtDesk(id, displayedStart, date, time);
        if (result.success) onSaved();
        else setError(result.error ?? "Jadwal belum dapat disimpan.");
      } catch { setError("Jadwal belum dapat disimpan. Periksa koneksi dan coba lagi."); }
    });
  }}>
    <label htmlFor={field + "-date"}>Tanggal baru</label>
    <input id={field + "-date"} type="date" required min={clinicDate.format(new Date())} value={date} disabled={saving}
      onChange={event => { setDate(event.target.value); setTime(""); setChoices([]); setError(""); setLoading(Boolean(event.target.value)); }} />
    <label htmlFor={field + "-time"}>Jam baru</label>
    <select id={field + "-time"} required disabled={saving || loading || !choices.length} value={time} onChange={event => setTime(event.target.value)}>
      <option value="">{loading ? "Memuat jam…" : "Pilih jam"}</option>
      {choices.map(slot => <option key={slot} value={slot}>{slot}</option>)}
    </select>
    {error && <div role="status">{error} {date && <button type="button" className="ops-detail-trigger" disabled={saving} onClick={() => {
      setLoading(true); setTime(""); setChoices([]); setError(""); setAttempt(n => n + 1);
    }}>Muat ulang jam</button>}</div>}
    <button type="submit" className="ops-primary" disabled={!time || saving || loading}>{saving ? "Menyimpan…" : "Simpan jadwal"}</button>
  </form>;
}
