"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelBookingByPatient, disablePatientReminder, getRescheduleTimes, rescheduleBookingByPatient } from "@/actions/booking-manage";

export function PatientReminderControl({ token, optedIn }: { token: string; optedIn: boolean }) {
  const [pending, start] = useTransition();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (saved) feedback.current?.focus(); }, [saved]);
  if (saved) return <p ref={feedback} tabIndex={-1} className="pt-note" role="status">Pengingat WhatsApp untuk reservasi ini sudah dimatikan.</p>;
  if (!optedIn) return null;
  return <section className="pt-reminder-management" aria-label="Pengingat WhatsApp">
    <h3>Pengingat WhatsApp</h3><p className="pt-help">Anda memilih pengingat 24 jam sebelum janji yang sudah dikonfirmasi.</p>
    <button type="button" className="pt-text-button" disabled={pending} onClick={() => start(async () => {
      setError("");
      try {
        if (await disablePatientReminder(token)) { setSaved(true); return; }
      } catch { /* Keep the existing preference visible so the patient can retry. */ }
      setError("Pengingat belum dapat dimatikan. Silakan coba lagi.");
    })}>{pending ? "Memproses…" : "Matikan pengingat"}</button>
    {error && <p role="alert" className="pt-notice-error">{error}</p>}
  </section>;
}

interface Props {
  token: string;
  canCancel: boolean;
  canReschedule: boolean;
  reason?: string;
  bookingStatus: string;
  rescheduleCount: number;
  earliestDate: string;
  schedulingZone: string;
  scheduleRevision: number;
  scheduleLabel: string;
}

type PatientAction = "reschedule" | "cancel";

export default function PatientPortalClient({ token, canCancel, canReschedule, reason, bookingStatus, rescheduleCount, earliestDate, schedulingZone, scheduleRevision, scheduleLabel }: Props) {
  const router = useRouter();
  const [intent, setIntent] = useState<{ action: PatientAction; revision: number } | null>(null);
  const [rejectedRevision, setRejectedRevision] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [choices, setChoices] = useState<Awaited<ReturnType<typeof getRescheduleTimes>> | null>(null);
  const lookup = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const rescheduleButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const previousAction = useRef<PatientAction | null>(null);
  const active = ["PENDING", "CONFIRMED"].includes(bookingStatus);
  // A server refresh can update the appointment while its old confirmation form is open.
  const changedWhileEditing = intent !== null && intent.revision !== scheduleRevision;
  const action = intent && !changedWhileEditing ? intent.action : null;
  const waitingForSchedule = rejectedRevision === scheduleRevision;
  const reviewSchedule = rejectedRevision !== null || (changedWhileEditing && !loading);

  useEffect(() => {
    if (action) {
      if (previousAction.current !== action) heading.current?.focus();
      previousAction.current = action;
    } else if (success || reviewSchedule) {
      feedback.current?.focus();
      previousAction.current = null;
    } else if (previousAction.current && !loading) {
      const trigger = previousAction.current === "reschedule" ? rescheduleButton : cancelButton;
      trigger.current?.focus();
      previousAction.current = null;
    }
  }, [action, success, reviewSchedule, loading]);

  function edit(next: PatientAction | null) {
    lookup.current++;
    setDate(""); setTime(""); setChoices(null);
    setIntent(next ? { action: next, revision: scheduleRevision } : null);
    setRejectedRevision(null); setError(""); setSuccess("");
  }

  function reviewLatest(revision: number) {
    edit(null);
    setRejectedRevision(revision);
    router.refresh();
  }

  async function loadTimes(day: string) {
    const request = ++lookup.current;
    setDate(day); setTime(""); setChoices(null);
    if (!day || !intent || changedWhileEditing) return;
    try {
      const result = await getRescheduleTimes(token, day, intent.revision);
      if (request !== lookup.current) return;
      if (result.scheduleChanged) { reviewLatest(intent.revision); return; }
      setChoices(result);
    } catch {
      if (request === lookup.current) setChoices({ times: [], error: "Jadwal belum dapat dimuat. Periksa koneksi dan coba lagi." });
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (loading || !action || !intent) return;
    setError(""); setSuccess(""); setLoading(true);
    lookup.current++;
    try {
      const result = action === "cancel" ? await cancelBookingByPatient(token, intent.revision)
        : await rescheduleBookingByPatient(token, date, time, intent.revision);
      if (result.scheduleChanged) { reviewLatest(intent.revision); return; }
      if (!result.success) {
        setError(result.error || "Perubahan belum tersimpan. Silakan coba lagi.");
        if (action === "reschedule") void loadTimes(date);
        return;
      }
      setSuccess(action === "cancel" ? "Reservasi berhasil dibatalkan." : "Jadwal berhasil diubah.");
      setIntent(null); setDate(""); setTime(""); router.refresh();
    } catch {
      setError("Perubahan belum dapat dikirim. Periksa koneksi dan coba lagi.");
    } finally { setLoading(false); }
  }

  if (!active && !success && !reviewSchedule) return null;
  return <div className="pt-management">
    {success && <p ref={feedback} tabIndex={-1} className="pt-note" role="status">{success}</p>}
    {reviewSchedule && <p ref={feedback} tabIndex={-1} className="pt-note" role="alert">
      Jadwal reservasi Anda sudah berubah. {waitingForSchedule
        ? <>Memuat jadwal terbaru… <button type="button" onClick={() => router.refresh()}>Muat ulang jadwal</button></>
        : <>Jadwal terbaru Anda adalah {scheduleLabel}. Periksa jadwal ini sebelum memilih tindakan baru.</>}
    </p>}
    {active && <>
      {reason && <p className="pt-note">{reason}</p>}
      {!canReschedule && canCancel && rescheduleCount >= 1 && <p className="pt-help">Anda sudah pernah mengubah jadwal. Untuk bantuan, hubungi pengelola.</p>}
      {!action && !loading && !waitingForSchedule && (canCancel || canReschedule) && <div className="pt-options">
        {canReschedule && <button ref={rescheduleButton} type="button" className="pt-secondary" onClick={() => edit("reschedule")}>Jadwalkan ulang</button>}
        {canCancel && <button ref={cancelButton} type="button" className="pt-text-button pt-danger-text" onClick={() => edit("cancel")}>Batalkan reservasi</button>}
      </div>}
      {action && <form className="pt-form pt-edit-appointment" onSubmit={submit}>
        <h3 ref={heading} tabIndex={-1}>{action === "cancel" ? "Batalkan reservasi ini?" : "Pilih jadwal baru"}</h3>
        {action === "cancel" ? <p className="pt-help">Jadwal ini akan dilepas. Untuk berkunjung kembali, Anda perlu membuat reservasi baru.</p> : <>
          <p className="pt-help">Anda dapat mengubah jadwal satu kali. Pilih waktu setidaknya 24 jam dari sekarang sesuai jam operasional praktisi.</p>
          <label htmlFor="new-date">Tanggal baru</label>
          <input id="new-date" type="date" min={earliestDate} disabled={loading} value={date}
            onChange={event => { setError(""); void loadTimes(event.target.value); }} required />
          {date && <section className="pt-times" aria-labelledby="reschedule-times-title">
            <h3 id="reschedule-times-title">Waktu tersedia <small className="pt-help">({schedulingZone})</small></h3>
            {!choices ? <p className="pt-note" role="status">Memuat jadwal…</p> :
              choices.error ? <p className="pt-note" role="alert">{choices.error} <button type="button" onClick={() => void loadTimes(date)}>Coba lagi</button></p> :
              choices.times.length === 0 ? <p className="pt-note" role="status">Tidak ada waktu lain yang tersedia pada tanggal ini. Pilih tanggal lain.</p> :
              <div className="pt-time-grid">{choices.times.map(slot => <button type="button" key={slot}
                aria-pressed={time === slot} disabled={loading} onClick={() => { setTime(slot); setError(""); }}>{slot}</button>)}</div>}
          </section>}
        </>}
        {error && <p className="pt-notice-error" role="alert">{error}</p>}
        <div className="pt-options">
          <button className={action === "cancel" ? "pt-danger" : "pt-primary"} disabled={loading || (action === "reschedule" && (!date || !time))} type="submit">
            {loading ? "Memproses…" : action === "cancel" ? "Ya, batalkan reservasi" : "Simpan jadwal baru"}
          </button>
          <button type="button" className="pt-secondary" disabled={loading} onClick={() => edit(null)}>Kembali</button>
        </div>
      </form>}
    </>}
  </div>;
}
