"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { createServiceAction, updateServiceAction, deleteServiceAction } from "@/actions/service-actions";
import { formatRupiah } from "@/components/booking/payment-details";
import { calculatePaymentAmount, MAX_SERVICE_PRICE } from "@/lib/payment/amount";
import { OperationsDialog } from "./operations-dialog";

const PRESET_COLORS = [
  ["Pinus", "#326b57"], ["Biru", "#3b82f6"], ["Toska", "#06b6d4"], ["Hijau", "#10b981"],
  ["Jingga", "#f59e0b"], ["Merah", "#ef4444"], ["Merah muda", "#ec4899"], ["Ungu", "#8b5cf6"],
];

interface ServiceData {
  id: string;
  name: string;
  duration: number;
  bufferTime: number;
  price: number;
  dpPercentage: number;
  description: string | null;
  isActive: boolean;
  isVirtual: boolean;
  color: string | null;
}

export function AddServiceButton({ onlinePayment }: { onlinePayment: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="ops-primary" onClick={() => setOpen(true)}>
        <svg aria-hidden="true" width="16" height="16" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
          <path strokeLinecap="round" d="M12 4.5v15m7.5-7.5h-15" />
        </svg>
        Tambah Layanan
      </button>
      {open && <ServiceModal onlinePayment={onlinePayment} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ServiceCardActions({ service, onlinePayment }: { service: ServiceData; onlinePayment: boolean }) {
  const [open, setOpen] = useState<"actions" | "edit" | "delete" | null>(null);
  return (
    <div data-dialog-host className="svc-actions" onKeyDown={event => {
      if (event.key === "Escape" && open === "actions") {
        setOpen(null);
        event.currentTarget.querySelector("button")?.focus();
      }
    }}>
      <button type="button" className="svc-icon" aria-label={"Aksi layanan " + service.name}
        aria-expanded={open === "actions"} onClick={() => setOpen(open === "actions" ? null : "actions")}>
        <svg aria-hidden="true" width="20" height="20" fill="currentColor" viewBox="0 0 24 24">
          <circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" />
        </svg>
      </button>
      {open === "actions" && <>
        <div className="svc-dismiss" onClick={() => setOpen(null)} />
        <div className="ops-dropdown svc-menu" onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.parentElement?.contains(event.relatedTarget)) setOpen(null);
        }}>
          <button type="button" onClick={() => setOpen("edit")}>Edit</button>
          <button type="button" className="svc-destructive" onClick={() => setOpen("delete")}>Hapus</button>
        </div>
      </>}
      {open === "edit" && <ServiceModal editData={service} onlinePayment={onlinePayment} onClose={() => setOpen(null)} />}
      {open === "delete" && <DeleteServiceDialog service={service} onClose={() => setOpen(null)} />}
    </div>
  );
}

function DeleteServiceDialog({ service, onClose }: { service: ServiceData; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <OperationsDialog label="Hapus layanan?" onClose={onClose}>
      <div className="svc-confirm">
        <h2>Hapus layanan?</h2>
        <p>Hapus <strong>{service.name}</strong> dari katalog? Jika ada reservasi, kuitansi, atau pasien di daftar tunggu, layanan akan dinonaktifkan dan datanya tetap tersedia.</p>
        {error && <p role="alert" className="ops-notice danger">{error}</p>}
        <div className="svc-buttons">
          <button type="button" className="svc-secondary" onClick={onClose}>Batal</button>
          <button type="button" className="svc-remove" disabled={pending} onClick={() => startTransition(async () => {
            const result = await deleteServiceAction(service.id);
            if (result.success) onClose();
            else setError(result.error || "Layanan belum dihapus. Coba lagi.");
          })}>{pending ? "Menghapus…" : "Hapus"}</button>
        </div>
      </div>
    </OperationsDialog>
  );
}

function FeePreview({ price, deposit, onlinePayment }: { price: number; deposit: number; onlinePayment: boolean }) {
  const validPrice = Number.isInteger(price) && price >= 0 && price <= MAX_SERVICE_PRICE;
  const validDeposit = Number.isInteger(deposit) && deposit >= 0 && deposit <= 100;
  const due = onlinePayment ? calculatePaymentAmount(price, deposit) : 0;
  return (
    <section className="svc-preview" aria-labelledby="svc-preview-title">
      <h3 id="svc-preview-title">Pratinjau biaya pasien</h3>
      <div aria-live="polite" aria-atomic="true">
        {validPrice && validDeposit ? <>
          <dl>
            <div><dt>Total</dt><dd>{price === 0 ? "Gratis" : formatRupiah(price)}</dd></div>
            <div className="svc-due"><dt>Bayar sekarang</dt><dd>{formatRupiah(due)}</dd></div>
            <div><dt>Sisa di kasir</dt><dd>{formatRupiah(price - due)}</dd></div>
          </dl>
          {price > 0 && (!onlinePayment || deposit === 0) && <p>{onlinePayment
            ? "DP 0% berarti pasien membayar penuh saat reservasi."
            : "Pembayaran online nonaktif. Seluruh tarif dibayar di kasir."}</p>}
        </> : <p>{validPrice ? "Masukkan DP berupa angka bulat dari 0 sampai 100%." : "Masukkan tarif dalam rupiah yang valid."}</p>}
      </div>
    </section>
  );
}

function ServiceModal({ onClose, editData, onlinePayment }: {
  onClose: () => void;
  editData?: ServiceData;
  onlinePayment: boolean;
}) {
  const [state, formAction, pending] = useActionState(editData ? updateServiceAction : createServiceAction, {
    error: null, success: false,
  });
  const [name, setName] = useState(editData?.name ?? "");
  const [duration, setDuration] = useState(String(editData?.duration ?? 30));
  const [buffer, setBuffer] = useState(String(editData?.bufferTime ?? 0));
  const [price, setPrice] = useState(String(editData?.price ?? 0));
  const [deposit, setDeposit] = useState(String(editData?.dpPercentage ?? 0));
  const [description, setDescription] = useState(editData?.description ?? "");
  const [color, setColor] = useState(editData?.color ?? PRESET_COLORS[0][1]);
  const [isVirtual, setIsVirtual] = useState(editData?.isVirtual ?? false);

  useEffect(() => {
    if (state.success) onClose();
  }, [state.success, onClose]);

  return (
    <OperationsDialog label={editData ? "Edit layanan" : "Tambah layanan"} onClose={onClose}>
      <div className="svc-editor">
        <div className="svc-heading">
          <h2>{editData ? "Edit layanan" : "Tambah layanan"}</h2>
          <button aria-label="Tutup formulir layanan" type="button" className="svc-icon" onClick={onClose}>
            <svg aria-hidden="true" width="20" height="20" fill="none" viewBox="0 0 24 24" strokeWidth={1.6} stroke="currentColor"><path strokeLinecap="round" d="m6 6 12 12M6 18 18 6" /></svg>
          </button>
        </div>
        <form action={data => {
          data.set("payload", JSON.stringify({
            id: editData?.id, name, duration: Number(duration), bufferTime: Number(buffer), price: Number(price),
            dpPercentage: Number(deposit), description, color, isVirtual,
          }));
          formAction(data);
        }}>
          <div className="svc-body">
            <div className="svc-fields">
              <label htmlFor="edit-service-name">Nama layanan
                <input id="edit-service-name" type="text" required minLength={2} value={name}
                  placeholder="Konsultasi umum" onChange={event => setName(event.target.value)} />
              </label>
              <div className="svc-pair">
                <label htmlFor="edit-service-duration">Durasi (menit)
                  <input id="edit-service-duration" type="number" inputMode="numeric" required min="5" max="480"
                    value={duration} onChange={event => setDuration(event.target.value)} />
                </label>
                <label htmlFor="edit-service-buffer">Jeda (menit)
                  <input id="edit-service-buffer" type="number" inputMode="numeric" min="0" max="60"
                    value={buffer} onChange={event => setBuffer(event.target.value)} />
                </label>
              </div>
              <div className="svc-pair">
                <label htmlFor="edit-service-price">Harga (Rp)
                  <input id="edit-service-price" type="number" inputMode="numeric" min="0" max={MAX_SERVICE_PRICE} step="1"
                    value={price} onChange={event => setPrice(event.target.value)} />
                </label>
                <label htmlFor="edit-service-deposit">DP (%)
                  <input id="edit-service-deposit" type="number" inputMode="numeric" min="0" max="100"
                    value={deposit} onChange={event => setDeposit(event.target.value)} />
                </label>
              </div>
            </div>
            <FeePreview price={Number(price)} deposit={Number(deposit)} onlinePayment={onlinePayment} />
            <div className="svc-fields svc-options">
              <label htmlFor="edit-service-description">Deskripsi <small>(opsional)</small>
                <textarea id="edit-service-description" rows={2} value={description} onChange={event => setDescription(event.target.value)} />
              </label>
              <label className="svc-consultation" htmlFor="edit-service-virtual">
                <span>Konsultasi online<small id="svc-virtual-hint">Buat tautan Google Meet saat reservasi dikonfirmasi.</small></span>
                <input id="edit-service-virtual" type="checkbox" role="switch" aria-label="Konsultasi online" aria-describedby="svc-virtual-hint"
                  checked={isVirtual} onChange={event => setIsVirtual(event.target.checked)} />
              </label>
              <fieldset>
                <legend>Warna kalender</legend>
                <div className="svc-colors">
                  {PRESET_COLORS.map(([label, hex]) => (
                    <button key={hex} type="button" className="svc-color" title={label} aria-label={"Warna " + label}
                      aria-pressed={color.toLowerCase() === hex} onClick={() => setColor(hex)}>
                      <span aria-hidden="true" style={{ backgroundColor: hex }} />
                    </button>
                  ))}
                  <input aria-label="Warna khusus" title="Warna khusus" id="service-custom-color" type="color" value={color} onChange={event => setColor(event.target.value)} />
                </div>
              </fieldset>
            </div>
          </div>
          {state.error && <p role="alert" className="ops-notice danger svc-error">{state.error}</p>}
          <div className="svc-footer">
            <button type="button" className="svc-secondary" onClick={onClose}>Batal</button>
            <button type="submit" className="ops-primary" disabled={pending}>{pending ? "Menyimpan…" : editData ? "Perbarui Layanan" : "Simpan Layanan"}</button>
          </div>
        </form>
      </div>
    </OperationsDialog>
  );
}
