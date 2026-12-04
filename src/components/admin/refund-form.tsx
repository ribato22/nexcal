"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { RefundMethod } from "@prisma/client";
import { readRecordedRefundAction, recordRefundAction } from "@/actions/refunds";
import { newRequestId } from "@/lib/client-request-id";
import { refundMethodLabels } from "@/lib/payment/refund-method";
import styles from "./finance.module.css";

type Receipt = { id: string; label: string; available: number; earliest: string };
type PendingRefund = { requestId: string; receiptId: string; amount: number; refundedAt: string; method?: RefundMethod };
const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });

function clinicTime(timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute;
}

export function RefundForm({ bookingId, operatorId, receipts, timezone }: {
  bookingId: string; operatorId: string; receipts: Receipt[]; timezone: string;
}) {
  const router = useRouter();
  const details = useRef<HTMLDetailsElement>(null);
  const submitting = useRef(false);
  const storageKey = "nexcal:pending-refund:" + operatorId + ":" + bookingId;
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState<PendingRefund | null>(null);
  const [missing, setMissing] = useState(false);
  const [selected, setSelected] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<RefundMethod | "">("");
  const [time, setTime] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [working, start] = useTransition();
  const eligible = receipts.filter(row => row.available > 0);
  const staleBalance = Boolean(saved && (receipts.find(r => r.id === saved.receiptId)?.available ?? 0) < saved.amount);
  const receipt = staleBalance ? undefined : eligible.find(item => item.id === selected) ?? eligible[0];

  const acknowledge = useCallback((period: string) => {
    sessionStorage.removeItem(storageKey);
    setSaved(null); setMissing(false);
    setError(""); setAmount(""); setTime(""); setMethod("");
    setSuccess("Pengembalian dana tercatat.");
    if (details.current) details.current.open = false;
    const query = new URLSearchParams({ period, booking: bookingId });
    const destination = "/admin/reports?" + query + "#pengembalian";
    if (location.pathname + location.search + location.hash === destination) router.refresh();
    else router.replace(destination);
  }, [bookingId, router, storageKey]);

  const verify = useCallback(async (attempt: PendingRefund) => {
    const result = await readRecordedRefundAction({ requestId: attempt.requestId, bookingId });
    if (result.state === "recorded" && result.period) acknowledge(result.period);
    setMissing(result.state === "missing");
    return result.state;
  }, [acknowledge, bookingId]);

  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const item = sessionStorage.getItem(storageKey);
        if (item) {
          const attempt: PendingRefund = JSON.parse(item);
          setSaved(attempt); setSelected(attempt.receiptId); setAmount(String(attempt.amount)); setTime(attempt.refundedAt);
          setMethod(attempt.method ?? "");
          const result = await readRecordedRefundAction({ requestId: attempt.requestId, bookingId });
          if (active && result.state === "recorded" && result.period) acknowledge(result.period);
          if (active) setMissing(result.state === "missing");
        }
      } catch {
        if (active) setError("Bukti pencatatan belum bisa diperiksa. Periksa kembali sebelum membuat pengembalian.");
      } finally { if (active) setLoaded(true); }
    }
    void restore();
    return () => { active = false; };
  }, [acknowledge, bookingId, storageKey]);

  if (!loaded) return null;
  return <div className={styles.refundAction}>
    {success && <p role="status">{success}</p>}
    {saved && <div>
      <p>Pencatatan {rupiah.format(saved.amount)} menunggu konfirmasi.</p>
      <button type="button" className={styles.exportLink} disabled={working} onClick={() => start(async () => {
        try {
          const state = await verify(saved);
          if (state !== "recorded") setError(state === "missing" ? "Pencatatan belum ditemukan. Masukkan alasan dan kirim kembali dengan kode yang sama." : "Pencatatan belum bisa diperiksa.");
        } catch { setError("Pencatatan belum bisa diperiksa."); }
      })}>Periksa pencatatan</button>
      {staleBalance && missing && <div>
        <p>Kode draf belum tercatat dan saldo penerimaan asal sudah berubah. Periksa catatan kas sebelum menutup draf.</p>
        <button type="button" className={styles.exportLink} disabled={working} onClick={() => start(async () => {
          try {
            if (await verify(saved) !== "missing") return;
            sessionStorage.removeItem(storageKey);
            setSaved(null); setMissing(false); setError(""); setAmount(""); setTime(""); setSelected(""); setMethod("");
          } catch { setError("Pencatatan belum bisa diperiksa."); }
        })}>Tutup draf</button>
      </div>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {receipt && <details ref={details}>
      <summary onClick={() => {
        if (!details.current?.open && !time) setTime(clinicTime(timezone));
      }}>{saved ? "Lanjutkan pencatatan" : "Catat pengembalian dana"}</summary>
      <form className={styles.refundForm} onSubmit={event => {
        event.preventDefault();
        if (working || submitting.current || !method) return;
        const form = event.currentTarget;
        const reason = String(new FormData(form).get("reason"));
        const attempt = { requestId: saved?.requestId ?? newRequestId(), receiptId: receipt.id, amount: Number(amount), refundedAt: time, method };
        submitting.current = true;
        setError(""); setSuccess("");
        start(async () => {
          try {
            // Keep the operation key and non-sensitive fields for a retry after a lost response.
            if (saved) {
              const state = await verify(saved);
              if (state === "recorded") return;
              if (state !== "missing") { setError("Pencatatan lama belum bisa diperiksa. Coba kembali setelah tersambung."); return; }
            }
            try { sessionStorage.setItem(storageKey, JSON.stringify(attempt)); }
            catch { setError("Aktifkan penyimpanan sesi browser agar pengembalian dapat dikirim ulang dengan aman."); return; }
            setSaved(attempt); setMissing(false);
            const result = await recordRefundAction({ ...attempt, reason });
            if (result.success) {
              form.reset();
              acknowledge(attempt.refundedAt.slice(0, 10));
            } else {
              setError(result.error ?? "Pengembalian belum tersimpan.");
            }
          } catch {
            setError("Konfirmasi penyimpanan belum diterima. Periksa pencatatan atau coba kembali dari tab ini.");
          } finally {
            submitting.current = false;
          }
        });
      }}>
        <p>Gunakan formulir ini setelah dana dikembalikan ke pasien.</p>
        <fieldset disabled={working}>
          <label>Penerimaan asal<select required value={receipt.id} onChange={e => { setSelected(e.target.value); setError(""); }}>
            {eligible.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          <label>Cara pengembalian<select required name="method" value={method} onChange={e => setMethod(e.target.value as RefundMethod | "")}>
            <option value="">Pilih cara pengembalian</option>
            {Object.entries(refundMethodLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Jumlah pengembalian (Rp)<input name="amount" type="number" inputMode="numeric" min="1" max={receipt.available} step="1" value={amount} onChange={e => setAmount(e.target.value)} required />
            <small>Maksimal {rupiah.format(receipt.available)}</small>
          </label>
          <label>Waktu pengembalian ({timezone})<input name="refundedAt" type="datetime-local" min={receipt.earliest || undefined} value={time} onChange={e => setTime(e.target.value)} required /></label>
          <label>Alasan pengembalian<textarea name="reason" rows={2} maxLength={500} required /></label>
        </fieldset>
        <button type="submit" className="nc-btn" disabled={working}>{working ? "Menyimpan…" : "Simpan pengembalian"}</button>
      </form>
    </details>}
  </div>;
}
