"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { getSeriesSummary } from "@/actions/series-summary";
import { formatRupiah, paymentLabels } from "@/components/booking/payment-details";
import { formatBookingTime } from "@/lib/booking-date";
import { OperationsDialog } from "./operations-dialog";
import "./series-summary.css";

type Summary = NonNullable<Awaited<ReturnType<typeof getSeriesSummary>>>;
type Visit = Summary["visits"][number];

const statusNames = {
  PENDING: "Menunggu", CONFIRMED: "Dikonfirmasi", CANCELLED: "Dibatalkan", COMPLETED: "Selesai", NO_SHOW: "Tidak hadir",
};

function paymentLine({ price, status, paymentStatus, netReceived }: Visit) {
  if (!price && !netReceived) return "Gratis";
  const label = paymentLabels[paymentStatus];
  if (paymentStatus === "REVIEW" || paymentStatus === "REFUNDED") return label;
  if (status === "CANCELLED" || status === "NO_SHOW") return netReceived ? label : "Tanpa tagihan";
  if (paymentStatus === "PARTIAL") return label + " · Sisa " + formatRupiah(Math.max(0, price - netReceived));
  return label + " · " + formatRupiah(price);
}

// Preview, print and shared text are derived from the same patient-facing lines.
function schedule(data: Summary, timeZone: string) {
  const day = new Intl.DateTimeFormat("id-ID", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const when = (date: Date) => day.format(date) + " · " + formatBookingTime(date, timeZone).replace(":", ".");
  const header = [data.clinic, "Jadwal kunjungan " + data.patient, "Waktu klinik (" + timeZone + ")"];
  const entries = data.visits.map((visit, index) => {
    const date = (index ? "" : "Kunjungan awal · ") + when(visit.startTime);
    const info = visit.service + " · " + visit.provider;
    const change = visit.previousStart ? "Dipindah dari " + when(visit.previousStart) : visit.moved ? "Jadwal dipindah" : "";
    const status = statusNames[visit.status];
    const payment = paymentLine(visit);
    return { date, info, change, status, payment };
  });
  const text = [header.join("\n"), ...entries.map(e =>
    [e.date, e.info, e.status, e.change, e.payment].filter(Boolean).join("\n"),
  )].join("\n\n");
  return { header, entries, text };
}

function Sheet({ header, entries }: ReturnType<typeof schedule>) {
  return <>
    <p>{header[0]}</p>
    <h2>{header[1]}</h2>
    <p>{header[2]}</p>
    <ol>
      {entries.map(({ date, info, change, status, payment }, index) =>
        <li key={index} className="series-summary-entry">
          <div>
            <strong>{date}</strong>
            <p>{info}</p>
            {change && <p>{change}</p>}
          </div>
          <div>
            <strong className={status === "Dibatalkan" ? "text-[var(--nc-danger)]" : undefined}>{status}</strong>
            <p>{payment}</p>
          </div>
        </li>)}
    </ol>
  </>;
}

// Attach print isolation only while the patient sheet is mounted, including for Ctrl+P.
function isolateSummary(sheet: HTMLDivElement | null) {
  if (!sheet) return;
  const { body } = sheet.ownerDocument;
  body.classList.add("series-summary-open");
  return () => body.classList.remove("series-summary-open");
}

export function SeriesSummaryButton({ sourceId, timeZone, label }: { sourceId: string; timeZone: string; label: string }) {
  const [preview, setPreview] = useState<ReturnType<typeof schedule> | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [manual, setManual] = useState(false);

  function close() {
    setPreview(null);
    setMessage("");
    setManual(false);
  }

  async function run(button: HTMLButtonElement, action: "open" | "copy" | "print" | "share") {
    setPending(true);
    setManual(false);
    setMessage("");
    try {
      const current = await getSeriesSummary(sourceId);
      if (!button.isConnected) return;
      if (!current) {
        setPreview(null);
        setMessage("Seri tidak tersedia untuk akun ini. Muat ulang daftar reservasi.");
        return;
      }
      const latest = schedule(current, timeZone);
      if (!preview || preview.text !== latest.text) {
        setPreview(latest);
        if (preview) setMessage("Jadwal atau pembayaran berubah. Periksa ringkasan terbaru.");
        return;
      }
      if (action === "print") window.print();
      if (action === "copy") {
        try {
          await navigator.clipboard.writeText(latest.text);
          setMessage("Ringkasan disalin.");
        } catch {
          setManual(true);
          setMessage("Pilih dan salin teks di bawah ini.");
        }
      }
      if (action === "share") {
        try {
          await navigator.share({ text: latest.text });
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "AbortError")) setMessage("Gunakan Salin ringkasan untuk membagikan jadwal.");
        }
      }
    } catch {
      setMessage("Ringkasan belum dapat diperiksa. Coba lagi.");
    } finally { setPending(false); }
  }

  return <div>
    <button type="button" aria-haspopup="dialog" className="ops-detail-trigger" aria-disabled={pending}
      onClick={event => { if (!pending) void run(event.currentTarget, "open"); }}>{label}</button>
    {!preview && (message || pending) && <p role="status">{message || "Memuat ringkasan…"}</p>}
    {preview && createPortal(<>
      <OperationsDialog label="Ringkasan seri" className="series-summary-dialog" onClose={close}>
        <div className="series-summary">
          <button type="button" className="ops-detail-close" aria-label="Tutup ringkasan" onClick={close}>
            <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m5 5 10 10M15 5 5 15" /></svg>
          </button>
          <div className="series-summary-sheet"><Sheet {...preview} /></div>
          <footer>
            <p role="status">{message || (pending ? "Memeriksa jadwal…" : "Pastikan penerimanya pasien yang bersangkutan.")}</p>
            {manual && <textarea aria-label="Teks ringkasan" readOnly value={preview.text} onFocus={e => e.currentTarget.select()} />}
            <div>
              <button type="button" disabled={pending} onClick={event => run(event.currentTarget, "print")}>Cetak jadwal</button>
              {typeof navigator.share === "function" && <button type="button" disabled={pending}
                onClick={event => run(event.currentTarget, "share")}>Bagikan</button>}
              <button type="button" className="ops-primary" disabled={pending} onClick={event => run(event.currentTarget, "copy")}>
                Salin ringkasan
              </button>
            </div>
          </footer>
        </div>
      </OperationsDialog>
      <div ref={isolateSummary} className="series-summary-print"><Sheet {...preview} /></div>
    </>, document.body)}
  </div>;
}
