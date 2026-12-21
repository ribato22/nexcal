"use client";

import { useState, type FormEvent } from "react";
import { joinPublicWaitlist } from "@/actions/public-waitlist";

export function WaitlistRequest({ serviceId, date, label, zone, times, hasSelectedTime, onOpen }: {
  serviceId: string; date: string; label: string; zone: string; times: string[];
  hasSelectedTime: boolean; onOpen: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const open = expanded && !hasSelectedTime;
  const [time, setTime] = useState(times[0]);
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const result = await joinPublicWaitlist({
        serviceTypeId: serviceId, date, startTime: time,
        patientName: form.get("name"), patientPhone: form.get("phone"), consent: form.has("consent"),
      });
      if (result.success) setSent(true);
      else setError(result.error);
    } catch {
      setError("Permintaan belum dapat dipastikan. Silakan coba lagi atau hubungi klinik.");
    } finally { setPending(false); }
  }

  if (sent) return <div className="pt-waitlist">
    <p role="status" className="pt-note"><strong>Permintaan diterima.</strong>
      {label}, pukul {time} {zone}. Anda belum memiliki reservasi untuk jam ini.
      Klinik akan menghubungi Anda jika ada tempat. Untuk keluar dari daftar, hubungi klinik.</p>
  </div>;

  return <div className="pt-waitlist">
    <button className="pt-text-button" type="button" aria-expanded={open} aria-controls="waitlist-form"
      disabled={pending} onClick={() => {
        if (!open) onOpen();
        setExpanded(!open);
      }}>
      {open ? "Tutup formulir daftar tunggu" : "Masuk daftar tunggu"}
    </button>
    <div id="waitlist-form" hidden={!open}>
      {open && <form className="pt-form" onSubmit={submit} aria-label="Daftar tunggu">
        <p className="pt-help">Pilih jam yang penuh pada {label}. Klinik akan menghubungi Anda jika ada tempat.
          Jam belum dipesan dan Anda belum perlu membayar.</p>
        <label htmlFor="wait-hour">Jam yang diinginkan</label>
        <select id="wait-hour" disabled={pending} value={time} onChange={event => setTime(event.target.value)}>
          {times.map(hour => <option key={hour} value={hour}>{hour} {zone}</option>)}
        </select>
        <label htmlFor="wait-name">Nama lengkap</label>
        <input id="wait-name" name="name" autoComplete="name" minLength={2} maxLength={100} required disabled={pending} />
        <label htmlFor="wait-phone">Nomor telepon</label>
        <input id="wait-phone" name="phone" type="tel" autoComplete="tel" maxLength={32} required disabled={pending} aria-describedby="wait-phone-hint" />
        <small className="pt-help" id="wait-phone-hint">Awali dengan 08 untuk Indonesia atau + dan kode negara untuk nomor luar negeri.</small>
        <div className="pt-reminder-choice">
          <input key={time} id="wait-consent" name="consent" type="checkbox" required disabled={pending} />
          <label htmlFor="wait-consent">Saya bersedia dihubungi klinik untuk jam ini.</label>
        </div>
        {error && <p role="alert" className="pt-notice-error">{error}</p>}
        <button type="submit" className="pt-primary" disabled={pending}>{pending ? "Mengirim…" : "Kirim permintaan"}</button>
      </form>}
    </div>
  </div>;
}
