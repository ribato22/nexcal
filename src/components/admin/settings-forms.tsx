"use client";

import { startTransition, useActionState, useState } from "react";
import { saveCalendarFeed, saveMultiwaSettings, saveGcalSettings, saveMidtransSettings } from "@/actions/settings";
import { midtransKeyError, midtransSignatureInputError, signatureModeError } from "@/lib/payment/midtrans-key";

// ============================================================
// Feedback Banner
// ============================================================

function Feedback({ state }: { state: { error: string | null; success: boolean } }) {
  if (state.success) {
    return (
      <div role="status" className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700 dark:border-green-800 dark:bg-green-950/30 dark:text-green-400">
        Pengaturan berhasil disimpan!
      </div>
    );
  }
  if (state.error) {
    return (
      <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-400">
        {state.error}
      </div>
    );
  }
  return null;
}

export function CalendarFeedForm({ connected }: { connected: boolean }) {
  const [state, formAction, isPending] = useActionState(saveCalendarFeed, { error: null, success: false });

  return (
    <section className="ops-sheet ops-padded">
      <h3 className="font-semibold text-slate-900 dark:text-white">Kalender Eksternal (ICS)</h3>
      <p id="calendar-feed-help" className="mb-4 text-sm text-slate-600 dark:text-slate-300">
        {connected ? "Kalender terhubung. " : ""}
        Gunakan tautan ICS terbitan Outlook atau kalender lain untuk memblokir waktu sibuk.
      </p>
      <div aria-live="polite"><Feedback state={state} /></div>
      <form action={formAction} className="space-y-3">
        <label htmlFor="calendar-feed-url" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
          {connected ? "Tautan ICS pengganti" : "Tautan ICS"}
        </label>
        <input id="calendar-feed-url" name="calendarFeedUrl" type="password" autoComplete="off"
          aria-describedby="calendar-feed-help" maxLength={2048} required
          placeholder="https://… atau webcal://…"
          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
        />
        <button type="submit" disabled={isPending} className="ops-primary">
          {isPending ? "Memproses…" : "Simpan Kalender"}
        </button>
        {connected && (
          <button type="submit" name="remove" value="true" formNoValidate disabled={isPending}
            className="ml-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50 dark:text-red-400 disabled:opacity-60">
            Putuskan
          </button>
        )}
      </form>
    </section>
  );
}

// ============================================================
// MultiWA Settings Form
// ============================================================

interface MultiwaData {
  multiwaUrl: string | null;
  multiwaApiKey: string | null;
  multiwaSessionId: string | null;
}

export function MultiwaSettingsForm({ data }: { data: MultiwaData }) {
  const [state, formAction, isPending] = useActionState(saveMultiwaSettings, {
    error: null,
    success: false,
  });

  return (
    <div className="ops-sheet ops-padded">
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-green-100 dark:bg-green-950/50">
          <svg className="h-5 w-5 text-green-600 dark:text-green-400" viewBox="0 0 24 24" fill="currentColor">
            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
          </svg>
        </div>
        <div>
          <h3 className="font-semibold text-slate-900 dark:text-white">WhatsApp (MultiWA)</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">Konfigurasi gateway notifikasi WhatsApp</p>
        </div>
      </div>

      <Feedback state={state} />

      <form action={formAction} className="space-y-3">
        <div>
          <label htmlFor="multiwaUrl" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">API URL</label>
          <input id="multiwaUrl" name="multiwaUrl" type="url" defaultValue={data.multiwaUrl || ""}
            placeholder="https://wa.example.com"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <div>
          <label htmlFor="multiwaApiKey" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">API Key</label>
          <input id="multiwaApiKey" name="multiwaApiKey" type="password" defaultValue={data.multiwaApiKey || ""}
            placeholder="Your API Key"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <div>
          <label htmlFor="multiwaSessionId" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Session ID</label>
          <input id="multiwaSessionId" name="multiwaSessionId" type="text" defaultValue={data.multiwaSessionId || ""}
            placeholder="default"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <button type="submit" disabled={isPending}
          className="ops-primary w-full"
        >
          {isPending ? "Menyimpan..." : "Simpan Pengaturan WhatsApp"}
        </button>
      </form>
    </div>
  );
}

// ============================================================
// GCal Settings Form
// ============================================================

interface GcalData {
  gcalClientId: string | null;
  gcalClientSecret: string | null;
}

export function GcalSettingsForm({ data }: { data: GcalData }) {
  const [state, formAction, isPending] = useActionState(saveGcalSettings, {
    error: null,
    success: false,
  });

  return (
    <div className="ops-sheet ops-padded">
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100 dark:bg-blue-950/50">
          <svg className="h-5 w-5 text-blue-600 dark:text-blue-400" viewBox="0 0 24 24" fill="currentColor">
            <path d="M19.5 22.5H4.5C3.12 22.5 2 21.38 2 20V6C2 4.62 3.12 3.5 4.5 3.5H6V2H8V3.5H16V2H18V3.5H19.5C20.88 3.5 22 4.62 22 6V20C22 21.38 20.88 22.5 19.5 22.5ZM4.5 5.5C4.22 5.5 4 5.72 4 6V20C4 20.28 4.22 20.5 4.5 20.5H19.5C19.78 20.5 20 20.28 20 20V6C20 5.72 19.78 5.5 19.5 5.5H4.5ZM20 9.5H4V7.5H20V9.5Z" />
          </svg>
        </div>
        <div>
          <h3 className="font-semibold text-slate-900 dark:text-white">Google Calendar</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">Kredensial OAuth untuk sinkronisasi kalender</p>
        </div>
      </div>

      <Feedback state={state} />

      <form action={formAction} className="space-y-3">
        <div>
          <label htmlFor="gcalClientId" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Client ID</label>
          <input id="gcalClientId" name="gcalClientId" type="text" defaultValue={data.gcalClientId || ""}
            placeholder="xxxx.apps.googleusercontent.com"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <div>
          <label htmlFor="gcalClientSecret" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Client Secret</label>
          <input id="gcalClientSecret" name="gcalClientSecret" type="password" defaultValue={data.gcalClientSecret || ""}
            placeholder="GOCSPX-xxxx"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <button type="submit" disabled={isPending}
          className="ops-primary w-full"
        >
          {isPending ? "Menyimpan..." : "Simpan Pengaturan Google Calendar"}
        </button>
      </form>
    </div>
  );
}

// ============================================================
// Midtrans Settings Form
// ============================================================

interface MidtransData {
  midtransServerKey: string | null;
  midtransClientKey: string | null;
  midtransIsProd: boolean;
  hasMidtransSignatureSecretKey: boolean;
}

export function MidtransSettingsForm({ data }: { data: MidtransData }) {
  const [serverKey, setServerKey] = useState(data.midtransServerKey ?? "");
  const [clientKey, setClientKey] = useState(data.midtransClientKey ?? "");
  const [isProduction, setIsProduction] = useState(data.midtransIsProd);
  const [signatureKey, setSignatureKey] = useState("");
  const [removeSignatureKey, setRemoveSignatureKey] = useState(false);
  const [state, formAction, isPending] = useActionState(async (previous: Parameters<typeof saveMidtransSettings>[0], formData: FormData) => {
    const result = await saveMidtransSettings(previous, formData);
    if (result.success) {
      setSignatureKey("");
      setRemoveSignatureKey(false);
    }
    return result;
  }, { error: null, success: false });
  const serverError = midtransKeyError(serverKey, "server", isProduction);
  const clientError = midtransKeyError(clientKey, "client", isProduction);
  const retainingAcrossModes = data.hasMidtransSignatureSecretKey && isProduction !== data.midtransIsProd
    && !signatureKey.trim() && !removeSignatureKey;
  const signatureError = retainingAcrossModes ? signatureModeError : midtransSignatureInputError(signatureKey, removeSignatureKey);
  const matchesSaved = serverKey.trim() === (data.midtransServerKey ?? "")
    && clientKey.trim() === (data.midtransClientKey ?? "")
    && isProduction === data.midtransIsProd && !signatureKey && !removeSignatureKey;

  return (
    <div className="ops-sheet ops-padded">
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-100 dark:bg-amber-950/50">
          <svg className="h-5 w-5 text-amber-600 dark:text-amber-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 0 0 2.25-2.25V6.75A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25v10.5A2.25 2.25 0 0 0 4.5 19.5Z" />
          </svg>
        </div>
        <div>
          <h3 className="font-semibold text-slate-900 dark:text-white">Midtrans</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">Pembayaran dan verifikasi webhook</p>
        </div>
      </div>

      <div aria-live="polite">{(!state.success || matchesSaved) && <Feedback state={state} />}</div>

      <form method="post" className="space-y-3" onSubmit={event => {
        event.preventDefault();
        const submission = new FormData(event.currentTarget);
        // Dispatch explicitly so React does not reset these fields when the server returns a validation error.
        startTransition(() => formAction(submission));
      }}>
        <div>
          <label htmlFor="midtrans-server-key" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Server Key</label>
          <input id="midtrans-server-key" name="midtransServerKey" type="password" value={serverKey}
            onChange={event => setServerKey(event.target.value)} autoComplete="off" spellCheck={false}
            aria-invalid={!!serverError} aria-describedby={serverError ? "midtrans-server-error" : undefined}
            placeholder={isProduction ? "Mid-server-…" : "SB-Mid-server-…"}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          {serverError && <p id="midtrans-server-error" aria-live="polite" className="mt-1 text-sm text-red-700 dark:text-red-400">{serverError}</p>}
        </div>
        <div>
          <label htmlFor="midtrans-client-key" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Client Key (opsional)</label>
          <input id="midtrans-client-key" name="midtransClientKey" type="password" value={clientKey}
            onChange={event => setClientKey(event.target.value)} autoComplete="off" spellCheck={false}
            aria-invalid={!!clientError} aria-describedby={clientError ? "midtrans-client-error midtrans-client-help" : "midtrans-client-help"}
            placeholder={isProduction ? "Mid-client-…" : "SB-Mid-client-…"}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          {clientError && <p id="midtrans-client-error" aria-live="polite" className="mt-1 text-sm text-red-700 dark:text-red-400">{clientError}</p>}
          <p id="midtrans-client-help" className="mt-1 text-xs text-slate-600 dark:text-slate-300">Boleh dikosongkan jika pelanggan membayar di halaman Midtrans.</p>
        </div>
        <div>
          <label htmlFor="midtrans-signature-key" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Signature Secret Key</label>
          <input id="midtrans-signature-key" name="midtransSignatureSecretKey" type="password" value={signatureKey}
            onChange={event => setSignatureKey(event.target.value)} disabled={removeSignatureKey || isPending}
            autoComplete="new-password" spellCheck={false} aria-invalid={!!signatureError}
            aria-describedby={signatureError ? "midtrans-signature-help midtrans-signature-error" : "midtrans-signature-help"}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          <p id="midtrans-signature-help" className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            {data.hasMidtransSignatureSecretKey
              ? "Kunci webhook sudah tersimpan. Biarkan kosong untuk mempertahankannya."
              : "Salin kunci webhook dari Access Keys Midtrans. Jika kosong, NexCal memakai Server Key untuk integrasi lama."}
          </p>
          {data.hasMidtransSignatureSecretKey && (
            <label className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input type="checkbox" name="removeMidtransSignatureSecretKey" value="true"
                checked={removeSignatureKey} disabled={isPending}
                onChange={event => { setRemoveSignatureKey(event.target.checked); setSignatureKey(""); }}
              />
              Hapus Signature Secret Key tersimpan
            </label>
          )}
          {signatureError && <p id="midtrans-signature-error" aria-live="polite" className="mt-1 text-sm text-red-700 dark:text-red-400">{signatureError}</p>}
        </div>
        <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-700 dark:bg-slate-800">
          <div>
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Mode Produksi</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isProduction ? "Produksi — Transaksi uang sungguhan" : "Sandbox — Mode pengujian"}
            </p>
          </div>
          <label className="relative inline-flex cursor-pointer items-center">
            <input type="checkbox" name="midtransIsProd" value="true" checked={isProduction}
              onChange={event => setIsProduction(event.target.checked)} aria-label="Mode Produksi" className="peer sr-only"
            />
            <div className="peer h-6 w-11 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-amber-500 peer-checked:after:translate-x-full peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 dark:bg-slate-600 dark:peer-checked:bg-amber-500" />
          </label>
        </div>
        <button type="submit" disabled={isPending || !!serverError || !!clientError || !!signatureError}
          className="ops-primary w-full"
        >
          {isPending ? "Menyimpan..." : "Simpan Pengaturan Midtrans"}
        </button>
      </form>
    </div>
  );
}
