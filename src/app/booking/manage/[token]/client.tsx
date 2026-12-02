"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { cancelBookingByPatient, rescheduleBookingByPatient } from "@/actions/booking-manage";

interface Props {
  token: string;
  canCancel: boolean;
  canReschedule: boolean;
  reason?: string;
  bookingStatus: string;
  rescheduleCount: number;
  earliestDate: string;
  schedulingZone: string;
}

export default function PatientPortalClient({ token, canCancel, canReschedule, reason, bookingStatus, rescheduleCount, earliestDate, schedulingZone }: Props) {
  const router = useRouter();
  const [action, setAction] = useState<"reschedule" | "cancel" | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const active = ["PENDING", "CONFIRMED"].includes(bookingStatus);

  function edit(next: typeof action) {
    setAction(next); setError(""); setSuccess("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (loading || !action) return;
    setError(""); setSuccess(""); setLoading(true);
    try {
      const result = action === "cancel" ? await cancelBookingByPatient(token) : await rescheduleBookingByPatient(token, date, time);
      if (!result.success) { setError(result.error || "Perubahan belum tersimpan. Silakan coba lagi."); return; }
      setSuccess(action === "cancel" ? "Reservasi berhasil dibatalkan." : "Jadwal berhasil diubah.");
      setAction(null); setDate(""); setTime(""); router.refresh();
    } catch {
      setError("Perubahan belum dapat dikirim. Periksa koneksi dan coba lagi.");
    } finally { setLoading(false); }
  }

  if (!active && !success) return null;
  return <div className="pt-management">
    {success && <p className="pt-note" role="status">{success}</p>}
    {active && <>
      {reason && <p className="pt-note">{reason}</p>}
      {!canReschedule && canCancel && rescheduleCount >= 1 && <p className="pt-help">Anda sudah pernah mengubah jadwal. Untuk bantuan, hubungi pengelola.</p>}
      {!action && (canCancel || canReschedule) && <div className="pt-options">
        {canReschedule && <button type="button" className="pt-secondary" onClick={() => edit("reschedule")}>Jadwalkan ulang</button>}
        {canCancel && <button type="button" className="pt-text-button pt-danger-text" onClick={() => edit("cancel")}>Batalkan reservasi</button>}
      </div>}
      {action && <form className="pt-form" onSubmit={submit}>
        <h3>{action === "cancel" ? "Batalkan reservasi ini?" : "Pilih jadwal baru"}</h3>
        {action === "cancel" ? <p className="pt-help">Jadwal ini akan dilepas. Untuk berkunjung kembali, Anda perlu membuat reservasi baru.</p> : <>
          <p className="pt-help">Anda dapat mengubah jadwal satu kali. Pilih waktu setidaknya 24 jam dari sekarang sesuai jam operasional praktisi.</p>
          <label htmlFor="new-date">Tanggal baru</label><input id="new-date" type="date" min={earliestDate} value={date} onChange={e => setDate(e.target.value)} required />
          <label htmlFor="new-time">Waktu baru ({schedulingZone})</label><input id="new-time" type="time" value={time} onChange={e => setTime(e.target.value)} required />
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
