"use client";

import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { getReceptionTimes, rescheduleBookingAtDesk } from "@/actions/booking-manage";

export function ReceptionReschedule({ id, startTime, scheduleRevision, scheduleLabel, timeZone, onConflict, onSaved }: {
  id: string; startTime: Date; scheduleRevision: number; scheduleLabel: string; timeZone: string;
  onConflict: (bookingId: string | null) => void; onSaved: () => void;
}) {
  const router = useRouter();
  const field = useId();
  const alert = useRef<HTMLParagraphElement>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const wasReviewing = useRef(false);
  const mounted = useRef(false);
  const displayedStart = startTime.toISOString();
  const clinicDate = new Intl.DateTimeFormat("sv-SE", { timeZone });
  const [editingRevision, setEditingRevision] = useState(scheduleRevision);
  const [rejectedRevision, setRejectedRevision] = useState<number | null>(null);
  const waitingForSchedule = rejectedRevision === scheduleRevision;
  const needsReview = editingRevision !== scheduleRevision || waitingForSchedule;
  const [date, setDate] = useState(clinicDate.format(startTime));
  const [time, setTime] = useState("");
  const [choices, setChoices] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, startSave] = useTransition();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (needsReview) alert.current?.focus();
    else if (wasReviewing.current) dateField.current?.focus();
    wasReviewing.current = needsReview;
  }, [needsReview]);

  const refreshSchedule = useCallback(() => {
    setRejectedRevision(editingRevision);
    onConflict(id);
    router.refresh();
  }, [editingRevision, id, onConflict, router]);

  useEffect(() => {
    let live = true;
    if (!date || needsReview) return;
    getReceptionTimes(id, displayedStart, date, editingRevision).then(result => {
      if (!live) return;
      if (result.scheduleChanged) { refreshSchedule(); return; }
      setChoices(result.times);
      setError(result.error ?? (result.times.length ? "" : "Tidak ada jam tersedia pada tanggal ini."));
      setLoading(false);
    }).catch(() => {
      if (live) { setLoading(false); setError("Jam belum dapat dimuat. Coba lagi."); }
    });
    return () => { live = false; };
  }, [id, displayedStart, editingRevision, date, attempt, needsReview, refreshSchedule]);

  if (needsReview) return <div className="ops-desk-reschedule">
    <p ref={alert} tabIndex={-1} role="alert">
      Jadwal reservasi berubah. {waitingForSchedule ? "Memuat jadwal terbaru…" : `Jadwal terbaru adalah ${scheduleLabel}.`}
    </p>
    {waitingForSchedule
      ? <button type="button" className="ops-detail-trigger" onClick={() => router.refresh()}>Muat ulang jadwal</button>
      : <button type="button" className="ops-detail-trigger" disabled={saving} onClick={() => {
        setEditingRevision(scheduleRevision); setRejectedRevision(null); onConflict(null);
        setDate(""); setTime(""); setChoices([]); setError(""); setLoading(false);
      }}>Tinjau jadwal terbaru</button>}
  </div>;

  return <form className="ops-desk-reschedule" onSubmit={event => {
    event.preventDefault();
    if (!date || !time || saving || loading) return;
    startSave(async () => {
      try {
        const result = await rescheduleBookingAtDesk(id, displayedStart, date, time, editingRevision);
        if (!mounted.current) return;
        if (result.scheduleChanged) refreshSchedule();
        else if (result.success) onSaved();
        else setError(result.error ?? "Jadwal belum dapat disimpan.");
      } catch { setError("Jadwal belum dapat disimpan. Periksa koneksi dan coba lagi."); }
    });
  }}>
    <label htmlFor={field + "-date"}>Tanggal baru</label>
    <input ref={dateField} id={field + "-date"} type="date" required min={clinicDate.format(new Date())} value={date} disabled={saving}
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
