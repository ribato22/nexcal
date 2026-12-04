"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { saveDailyCashClosingAction } from "@/actions/cash-closing";
import type { CashClosingView } from "@/lib/payment/cash-closing";
import { cashRupiah as rupiah, describeCashVariance } from "./cash-format";
import { CashClosingReview } from "./cash-closing-review";
import styles from "./finance.module.css";

function readRupiah(value: string) {
  const text = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(text)) return null;
  const digits = text.replaceAll(".", "");
  return digits.length <= 15 ? BigInt(digits) : null;
}

type Props = {
  period: string;
  timezone: string;
  closing: CashClosingView;
  netCashMovement: number;
  incomplete: boolean;
};

export function CashDrawerComparison({ period, timezone, closing, netCashMovement, incomplete }: Props) {
  const router = useRouter();
  const submitting = useRef(false);
  const focusSavedHeading = useRef(false);
  const [pending, startTransition] = useTransition();
  const [openingText, setOpeningText] = useState("");
  const [countedText, setCountedText] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const opening = readRupiah(openingText);
  const counted = readRupiah(countedText);
  const expected = opening === null ? null : opening + BigInt(netCashMovement);
  const variance = expected === null || counted === null ? null : counted - expected;
  const saved = closing.saved;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (opening === null || counted === null || submitting.current || pending) return;
    const input = { period, opening: opening.toString(), counted: counted.toString(), note, dayToken: closing.dayToken };
    submitting.current = true;
    focusSavedHeading.current = true;
    setError("");
    startTransition(async () => {
      try {
        const result = await saveDailyCashClosingAction(input);
        if (result.success) router.refresh();
        else setError(result.error ?? "Tutup kas belum tersimpan.");
      } catch {
        setError("Konfirmasi penyimpanan belum diterima. Muat ulang laporan untuk memeriksa hasilnya.");
      } finally {
        submitting.current = false;
      }
    });
  }

  if (saved) {
    const closedTime = new Intl.DateTimeFormat("id-ID", {
      day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
      timeZone: timezone, timeZoneName: "short",
    }).format(new Date(saved.closedAt));
    return <section className={styles.panel} aria-labelledby="tutup-kas-tersimpan">
      <div className={styles.sectionHead}><div>
        <h2 id="tutup-kas-tersimpan" tabIndex={-1} ref={element => {
          if (element && focusSavedHeading.current) {
            focusSavedHeading.current = false;
            element.focus({ preventScroll: true });
          }
        }}>Tutup kas tersimpan</h2>
        <p>Ditutup oleh {saved.closedByName} · <time dateTime={saved.closedAt}>{closedTime}</time></p>
      </div></div>
      {saved.needsReview && <div className={styles.closingReview}>
        <strong>Perlu diperiksa</strong>
        <p>Catatan transaksi untuk tanggal ini berubah. <a href="#transaksi-susulan">Periksa transaksi susulan</a></p>
      </div>}
      {!saved.needsReview && Boolean(closing.inspection?.reviews.length) &&
        <p className={styles.reviewStatus} data-status="reviewed" role="status">Sudah diperiksa</p>}
      <dl className={styles.closingFigures} aria-label="Catatan saat penutupan">
        <div><dt>Saldo awal laci</dt><dd>{rupiah.format(BigInt(saved.opening))}</dd></div>
        <div><dt>Tunai masuk</dt><dd>{rupiah.format(BigInt(saved.cashIn))}</dd></div>
        <div><dt>Tunai keluar</dt><dd>{rupiah.format(BigInt(saved.cashOut))}</dd></div>
        <div><dt>Uang yang diharapkan</dt><dd>{rupiah.format(BigInt(saved.expected))}</dd></div>
        <div><dt>Uang fisik terhitung</dt><dd>{rupiah.format(BigInt(saved.counted))}</dd></div>
        <div><dt>Selisih kas</dt><dd>{describeCashVariance(BigInt(saved.variance))}</dd></div>
      </dl>
      {saved.note && <dl className={styles.closingNote}><dt>Catatan petugas</dt><dd>{saved.note}</dd></dl>}
      {closing.inspection && <CashClosingReview period={period} timezone={timezone} inspection={closing.inspection}
        needsReview={saved.needsReview} originalMovement={BigInt(saved.cashIn) - BigInt(saved.cashOut)}
        currentMovement={netCashMovement} incomplete={incomplete} />}
    </section>;
  }

  return <details className={styles.refundAction}>
    <summary>Cocokkan kas fisik</summary>
    {incomplete ? <p>Ada transaksi yang metode pembayarannya atau cara pengembaliannya belum tercatat. Cocokkan transaksi tersebut dengan bukti kas sebelum menghitung selisih.</p> :
      <form className={styles.refundForm} onSubmit={save}>
        <p>Saldo awal ditambah perubahan kas tunai hari ini menghasilkan jumlah yang seharusnya ada di laci.</p>
        <fieldset aria-label="Penghitungan kas fisik" disabled={pending}>
          <label>Saldo awal laci (Rp)
            <input type="text" inputMode="numeric" autoComplete="off" required maxLength={19} value={openingText} onChange={e => setOpeningText(e.target.value)}
              aria-invalid={Boolean(openingText && opening === null)} />
            {openingText && opening === null && <small>Masukkan rupiah utuh hingga 15 digit, misalnya 100.000.</small>}
          </label>
          <label>Uang fisik terhitung (Rp)
            <input type="text" inputMode="numeric" autoComplete="off" required maxLength={19} value={countedText} onChange={e => setCountedText(e.target.value)}
              aria-invalid={Boolean(countedText && counted === null)} />
            {countedText && counted === null && <small>Masukkan rupiah utuh hingga 15 digit, misalnya 225.000.</small>}
          </label>
        </fieldset>
        <dl className={styles.bookingBalance} aria-live="polite">
          <div><dt>Uang yang diharapkan</dt><dd>{expected === null ? "—" : rupiah.format(expected)}</dd></div>
          <div><dt>Selisih kas</dt><dd>{variance === null ? "—" : describeCashVariance(variance)}</dd></div>
        </dl>
        <label>Catatan petugas (opsional)
          <textarea name="note" rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} disabled={pending} />
        </label>
        {error && <div className={styles.closingError}>
          <p role="alert">{error}</p>
          <button type="button" className={styles.exportLink} disabled={pending} onClick={() => {
            setError("");
            startTransition(() => router.refresh());
          }}>Muat ulang laporan</button>
        </div>}
        <button type="submit" className="nc-btn" disabled={pending || opening === null || counted === null}>
          {pending ? "Memproses…" : "Simpan tutup kas"}
        </button>
      </form>}
  </details>;
}
