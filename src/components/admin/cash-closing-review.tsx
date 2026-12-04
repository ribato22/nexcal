"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { reviewDailyCashClosingAction } from "@/actions/cash-closing";
import type { CashClosingView } from "@/lib/payment/cash-closing";
import { newRequestId } from "@/lib/client-request-id";
import { cashRupiah } from "./cash-format";
import styles from "./finance.module.css";

type Inspection = NonNullable<CashClosingView["inspection"]>;
type Props = {
  period: string;
  timezone: string;
  inspection: Inspection;
  needsReview: boolean;
  originalMovement: bigint;
  currentMovement: number;
  incomplete: boolean;
};

function signedRupiah(value: string | number | bigint) {
  const amount = BigInt(value);
  return amount > 0 ? "+" + cashRupiah.format(amount) : cashRupiah.format(amount);
}

export function CashClosingReview({ period, timezone, inspection, needsReview, originalMovement, currentMovement, incomplete }: Props) {
  const router = useRouter();
  const busy = useRef(false);
  const attempt = useRef<{ requestId: string; reviewToken: string; note: string } | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const focusOnHistory = useRef(false);
  const { reviews, entries } = inspection;
  const clock = new Intl.DateTimeFormat("id-ID", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
    timeZone: timezone, timeZoneName: "short",
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedNote = note.trim();
    if (!needsReview || !trimmedNote || busy.current || pending) return;
    if (attempt.current?.reviewToken !== inspection.reviewToken || attempt.current.note !== trimmedNote) {
      attempt.current = { requestId: newRequestId(), reviewToken: inspection.reviewToken, note: trimmedNote };
    }
    const input = { ...attempt.current, period };
    busy.current = true;
    setError("");
    startTransition(async () => {
      try {
        const result = await reviewDailyCashClosingAction(input);
        if (result.success) {
          setNote("");
          focusOnHistory.current = true;
          router.refresh();
        } else setError(result.error ?? "Pemeriksaan belum tersimpan.");
      } catch {
        setError("Konfirmasi pemeriksaan belum diterima. Muat ulang laporan untuk melihat catatan terbaru.");
      } finally {
        busy.current = false;
      }
    });
  }

  if (!needsReview && !reviews.length) return null;
  const entryRows = entries.map(entry => {
    const label = entry.kind === "receipt" ? "Penerimaan" : "Pengembalian";
    const query = new URLSearchParams({ period, booking: entry.bookingId });
    return <li key={entry.kind + entry.id}>
      <div className={styles.reviewIdentity}>
        <strong>{label} · {entry.methodLabel}</strong>
        <time dateTime={entry.effectiveAt}>Waktu transaksi · {clock.format(new Date(entry.effectiveAt))}</time>
        <small title={entry.id}>{entry.kind === "receipt" ? "Kuitansi" : "Pengembalian"} #{entry.id.slice(-9)}</small>
        <Link href={`/admin/reports?${query}`} target="_blank" rel="noopener noreferrer"
          aria-label={`Buka reservasi ${entry.bookingId} di tab baru`}>
          Reservasi #{entry.bookingId.slice(-9)} <span aria-hidden="true">↗</span>
        </Link>
      </div>
      <dl className={styles.reviewEntryAmounts}>
        <div><dt>Nominal</dt><dd>{cashRupiah.format(BigInt(entry.amount))}</dd></div>
        <div><dt>Dampak ke kas</dt><dd>{entry.cashImpact === null ? "Belum diketahui" : signedRupiah(entry.cashImpact)}</dd></div>
      </dl>
    </li>;
  });
  const reviewRows = reviews.map(review => <li key={review.id}>
    <div><strong>{review.reviewedByName}</strong> · <time dateTime={review.reviewedAt}>{clock.format(new Date(review.reviewedAt))}</time></div>
    <p>{review.note}</p>
  </li>);

  return <>
    {needsReview && <section id="transaksi-susulan" className={styles.reviewSection} aria-labelledby="susulan-heading">
      <h3 id="susulan-heading">Transaksi susulan</h3>
      <dl className={styles.closingFigures} aria-label="Perbandingan pergerakan kas tercatat">
        <div><dt>Saat kas ditutup</dt><dd>{signedRupiah(originalMovement)}</dd></div>
        <div><dt>Pergerakan kas terkini</dt><dd>{signedRupiah(currentMovement)}</dd></div>
        <div><dt>{reviews.length ? "Sejak pemeriksaan terakhir" : "Sejak kas ditutup"}</dt>
          <dd>{signedRupiah(inspection.cashChange)}</dd></div>
      </dl>
      {inspection.legacyBaseline && <p className={styles.reviewMessage}>
        Catatan lama hanya menyimpan total saat penutupan. Cocokkan perubahan di atas dengan rincian penerimaan dan pengembalian tanggal ini.
      </p>}
      {!inspection.legacyBaseline && !entryRows.length && <p className={styles.reviewMessage}>
        Rincian transaksi yang sudah tercatat berubah. Periksa penerimaan dan pengembalian pada laporan tanggal ini.
      </p>}
      {incomplete && <p className={styles.reviewMessage}>
        Ada transaksi dengan metode yang belum tercatat. Periksa bukti pembayaran untuk memastikan dampaknya terhadap kas.
      </p>}
      {entryRows.length > 0 && <>
        <ul className={styles.reviewEntries} aria-label="Rincian transaksi susulan">{entryRows.slice(0, 5)}</ul>
        {entryRows.length > 5 && <details className={styles.chartData}>
          <summary>Lihat {entryRows.length - 5} transaksi lainnya</summary>
          <ul className={styles.reviewEntries}>{entryRows.slice(5)}</ul>
        </details>}
      </>}
      <form className={styles.refundForm} onSubmit={submit} aria-busy={pending}>
        <label>Catatan pemeriksaan
          <textarea required maxLength={500} rows={2} value={note} disabled={pending}
            onChange={event => setNote(event.target.value)} />
        </label>
        {error && <div className={styles.closingError}>
          <p role="alert">{error}</p>
          <button type="button" className={styles.exportLink} disabled={pending} onClick={() => {
            setError("");
            startTransition(() => router.refresh());
          }}>Muat ulang laporan</button>
        </div>}
        <button type="submit" className="nc-btn" disabled={pending || !note.trim()}>
          {pending ? "Memproses…" : "Tandai sudah diperiksa"}
        </button>
      </form>
    </section>}
    {reviews.length > 0 && <section id="riwayat-pemeriksaan" className={styles.reviewSection} aria-labelledby="pemeriksaan-heading">
      <h3 id="pemeriksaan-heading" tabIndex={-1} ref={element => {
        if (element && focusOnHistory.current && !needsReview) {
          focusOnHistory.current = false;
          element.focus({ preventScroll: true });
        }
      }}>Riwayat pemeriksaan</h3>
      <ol className={styles.reviewTrail}>{reviewRows.slice(0, 5)}</ol>
      {reviewRows.length > 5 && <details className={styles.chartData}>
        <summary>Lihat {reviewRows.length - 5} pemeriksaan sebelumnya</summary>
        <ol className={styles.reviewTrail} start={6}>{reviewRows.slice(5)}</ol>
      </details>}
    </section>}
  </>;
}
