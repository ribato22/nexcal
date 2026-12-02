"use client";

import { useState } from "react";
import { changeCalendarSubscription } from "@/actions/calendar-subscription";

export function CalendarSubscriptionCard({ currentHash }: { currentHash: string | null }) {
  const [issued, setIssued] = useState<{ hash: string | null; url: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const link = issued?.hash === currentHash ? issued.url : "";

  async function change(operation: "issue" | "revoke") {
    setPending(true);
    setError("");
    setMessage("");
    try {
      const result = await changeCalendarSubscription(currentHash, operation);
      if ("error" in result) {
        setError(result.error);
        return;
      }
      const url = result.path ? new URL(result.path, window.location.origin).href : "";
      setIssued({ url, hash: result.hash });
      setMessage(url ? "Tautan siap digunakan. Salin sebelum meninggalkan halaman ini." : "Akses ke kalender telah dicabut.");
    } catch {
      setError("Perubahan belum dapat dipastikan. Muat ulang halaman untuk memeriksa status tautan.");
    } finally {
      setPending(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setMessage("Tautan disalin.");
    } catch {
      setMessage("Pilih tautan dan salin secara manual.");
    }
  }

  return (
    <section className="ops-sheet ops-padded space-y-3">
      <h3 className="font-semibold">Langganan kalender praktisi</h3>
      <p className="text-sm">Tambahkan jadwal Anda ke Outlook atau Apple Calendar. Pemegang tautan hanya melihat jam dan judul “Janji terkonfirmasi”.</p>
      {currentHash && <p className="text-sm">Tautan aktif. Mengganti atau mencabut tautan menghentikan pembaruan melalui tautan lama.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button className="ops-primary" type="button" disabled={pending} onClick={() => change("issue")}>
          {currentHash ? "Ganti tautan" : "Aktifkan tautan"}
        </button>
        {currentHash && <button type="button" className="rounded-lg px-3 py-2.5 text-sm font-medium text-[var(--ops-danger)] disabled:opacity-50" disabled={pending} onClick={() => change("revoke")}>Cabut akses</button>}
      </div>
      {link && <div className="space-y-2">
        <label htmlFor="calendar-subscription-url" className="block text-sm font-medium">Tautan langganan privat</label>
        <input id="calendar-subscription-url" className="w-full rounded-lg border px-3 py-2 text-sm" type="url" readOnly value={link}
          onFocus={event => event.currentTarget.select()} />
        <button type="button" className="rounded-lg border border-[var(--nc-line)] px-3 py-2 text-sm font-medium" onClick={copy}>Salin tautan</button>
      </div>}
      <p role="status" className="text-sm">{message}</p>
      {error && <p role="alert" className="ops-notice danger">{error}</p>}
    </section>
  );
}
