"use client";

import { useActionState } from "react";
import { useRouter } from "next/navigation";
import { manageOutboundWebhook } from "@/actions/outbound-webhook";

interface WebhookCardProps {
  host: string | null;
  latest: { type: string; state: "pending" | "delivered" | "failed"; attempts: number } | null;
}

const deliveryLabel = {
  pending: "Dalam antrean",
  delivered: "Diterima tujuan",
  failed: "Pengiriman gagal",
};

export function OutboundWebhookCard({ host, latest }: WebhookCardProps) {
  const router = useRouter();
  const [result, action, pending] = useActionState(manageOutboundWebhook, { error: null, message: null });

  return (
    <section className="ops-sheet ops-padded space-y-3" aria-labelledby="webhook-heading">
      <h3 id="webhook-heading" className="font-semibold">Webhook reservasi</h3>
      <p className="text-sm text-slate-600">
        Kirim perubahan reservasi ke n8n atau aplikasi lain melalui HTTPS. Nama, nomor telepon, dan catatan pasien tetap privat.
      </p>
      {host && (
        <div className="space-y-2 text-sm">
          <p>Tujuan aktif <strong className="break-all">{host}</strong></p>
          {latest && (
            <p aria-live="polite">
              {deliveryLabel[latest.state]} · <code className="break-all">{latest.type}</code> · {latest.attempts} percobaan
            </p>
          )}
          <form action={action} className="flex flex-wrap items-center gap-3">
            <button type="submit" className="ops-primary" name="intent" value="test" disabled={pending}>Kirim uji</button>
            <button type="button" className="min-h-10 underline" onClick={() => router.refresh()}>Perbarui status</button>
          </form>
        </div>
      )}
      {result.error && <p role="alert" className="ops-notice danger text-sm">{result.error}</p>}
      {result.message && <p role="status" className="ops-notice text-sm">{result.message}</p>}
      <details open={!host} key={host || "disconnected"}>
        <summary className="cursor-pointer py-2 text-sm font-medium">{host ? "Ubah tujuan atau nonaktifkan" : "Hubungkan aplikasi"}</summary>
        {host && <p className="my-2 text-sm text-slate-600">Mengganti atau menonaktifkan tujuan membatalkan antrean untuk tujuan lama.</p>}
        <form action={action} className="space-y-3">
          <div>
            <label className="mb-1 block text-sm" htmlFor="webhook-url">URL webhook tujuan</label>
            <input id="webhook-url" name="url" type="url" placeholder="https://otomasi.example.com/webhook/…"
              required maxLength={2048} autoComplete="off" spellCheck={false} className="w-full rounded-lg border px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-sm" htmlFor="webhook-secret">Kunci tanda tangan</label>
            <input id="webhook-secret" name="secret" type="password" required minLength={32} maxLength={256}
              autoComplete="new-password" pattern={"[\\x21-\\x7E]{32,256}"} aria-describedby="webhook-secret-help" className="w-full rounded-lg border px-3 py-2 text-sm" />
            <p id="webhook-secret-help" className="mt-1 text-xs text-slate-600">Gunakan 32–256 karakter ASCII tanpa spasi. Simpan kunci yang sama di aplikasi tujuan.</p>
          </div>
          <button type="submit" className="ops-primary" name="intent" value="save" disabled={pending}>
            {host ? "Ganti tujuan dan kunci" : "Aktifkan webhook"}
          </button>
        </form>
        {host && (
          <form action={action}>
            <button type="submit" className="mt-2 min-h-10 text-sm underline" name="intent" value="disable" disabled={pending}>
              Nonaktifkan webhook
            </button>
          </form>
        )}
      </details>
    </section>
  );
}
