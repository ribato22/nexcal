"use client";

import { useState } from "react";
import styles from "./finance.module.css";

const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });

function readRupiah(value: string) {
  const text = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(text)) return null;
  return BigInt(text.replaceAll(".", ""));
}

export function CashDrawerComparison({ netCashMovement, incomplete }: { netCashMovement: number; incomplete: boolean }) {
  const [openingText, setOpeningText] = useState("");
  const [countedText, setCountedText] = useState("");
  const opening = readRupiah(openingText);
  const counted = readRupiah(countedText);
  const expected = opening === null ? null : opening + BigInt(netCashMovement);
  const variance = expected === null || counted === null ? null : counted - expected;

  return <details className={styles.refundAction}>
    <summary>Cocokkan kas fisik</summary>
    {incomplete ? <p>Ada transaksi yang metode pembayarannya atau cara pengembaliannya belum tercatat. Cocokkan transaksi tersebut dengan bukti kas sebelum menghitung selisih.</p> :
      <div className={styles.refundForm}>
        <p>Saldo awal ditambah perubahan kas tunai hari ini menghasilkan jumlah yang seharusnya ada di laci.</p>
        <fieldset aria-label="Penghitungan kas fisik">
          <label>Saldo awal laci (Rp)
            <input type="text" inputMode="numeric" autoComplete="off" value={openingText} onChange={e => setOpeningText(e.target.value)}
              aria-invalid={Boolean(openingText && opening === null)} />
            {openingText && opening === null && <small>Masukkan rupiah utuh, misalnya 100.000.</small>}
          </label>
          <label>Uang fisik terhitung (Rp)
            <input type="text" inputMode="numeric" autoComplete="off" value={countedText} onChange={e => setCountedText(e.target.value)}
              aria-invalid={Boolean(countedText && counted === null)} />
            {countedText && counted === null && <small>Masukkan rupiah utuh, misalnya 225.000.</small>}
          </label>
        </fieldset>
        <dl className={styles.bookingBalance} aria-live="polite">
          <div><dt>Uang yang diharapkan</dt><dd>{expected === null ? "—" : rupiah.format(expected)}</dd></div>
          <div><dt>Selisih kas</dt><dd>{variance === null ? "—" : variance < 0 ? `Kurang ${rupiah.format(-variance)}` :
            variance > 0 ? `Lebih ${rupiah.format(variance)}` : `Sesuai (${rupiah.format(0)})`}</dd></div>
        </dl>
      </div>}
  </details>;
}
