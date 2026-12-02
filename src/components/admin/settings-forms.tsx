"use client";

import { useActionState, useState } from "react";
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

const emptySecret = { value: "", remove: false };
type SecretDraft = typeof emptySecret;

function SecretField({ id, name, label, stored, draft, onChange, pending, hint, error, placeholder }: {
  id: string;
  name: string;
  label: string;
  stored: boolean;
  draft: SecretDraft;
  onChange: (draft: SecretDraft) => void;
  pending: boolean;
  hint?: string;
  error?: string | null;
  placeholder?: string;
}) {
  const removeName = "remove" + name.charAt(0).toUpperCase() + name.slice(1);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">{label}</label>
      <input id={id} name={name} type="password" value={draft.value}
        onChange={event => onChange({ value: event.target.value, remove: false })}
        disabled={draft.remove || pending} autoComplete="new-password" spellCheck={false}
        placeholder={placeholder} aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-help ${id}-error` : `${id}-help`}
        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
      <p id={`${id}-help`} className="mt-1 text-xs text-slate-600 dark:text-slate-300">
        {stored ? "Kunci sudah tersimpan. Biarkan kosong untuk mempertahankannya." : (hint || "Belum ada kunci tersimpan.")}
      </p>
      {stored && <label className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
        <input type="checkbox" name={removeName} value="true" checked={draft.remove} disabled={pending}
          onChange={event => onChange({ value: "", remove: event.target.checked })} />
        Hapus {label} tersimpan
      </label>}
      {error && <p id={`${id}-error`} aria-live="polite" className="mt-1 text-sm text-red-700 dark:text-red-400">{error}</p>}
    </div>
  );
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

function LegacyValueReview({ name, label, checked, disabled, onChange }: {
  name: string; label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void;
}) {
  return (
    <label className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
      <input type="checkbox" name={name} value="true" checked={checked} disabled={disabled}
        onChange={event => onChange(event.target.checked)} />
      Hapus {label} lama
    </label>
  );
}

// ============================================================
// MultiWA Settings Form
// ============================================================

interface MultiwaData {
  whatsappRemindersEnabled: boolean;
  multiwaUrl: string | null;
  needsMultiwaUrlReview: boolean;
  hasMultiwaApiKey: boolean;
  multiwaSessionId: string | null;
}

export function MultiwaSettingsForm({ data }: { data: MultiwaData }) {
  const [url, setUrl] = useState(data.multiwaUrl ?? "");
  const [clearLegacyUrl, setClearLegacyUrl] = useState(false);
  const [sessionId, setSessionId] = useState(data.multiwaSessionId ?? "");
  const [reminders, setReminders] = useState(data.whatsappRemindersEnabled);
  const [apiKey, setApiKey] = useState(emptySecret);
  const [state, formAction, isPending] = useActionState(async (previous: Parameters<typeof saveMultiwaSettings>[0], form: FormData) => {
    const result = await saveMultiwaSettings(previous, form);
    if (result.success) {
      setApiKey(emptySecret);
      setClearLegacyUrl(false);
    }
    return result;
  }, { error: null, success: false });
  const unresolvedUrl = data.needsMultiwaUrlReview && !url.trim() && !clearLegacyUrl;
  const changingUrl = url.trim() !== (data.multiwaUrl ?? "") || clearLegacyUrl;
  const readyForReminders = Boolean(url.trim() && sessionId.trim() && !apiKey.remove && (apiKey.value.trim() || data.hasMultiwaApiKey));
  const apiKeyError = data.hasMultiwaApiKey && changingUrl && !apiKey.value.trim() && !apiKey.remove
    ? "Untuk mengubah URL tujuan, masukkan API Key untuk tujuan baru atau hapus kunci tersimpan."
    : null;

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
          <input id="multiwaUrl" name="multiwaUrl" type="url" value={url} onChange={event => setUrl(event.target.value)}
            disabled={isPending || clearLegacyUrl} aria-describedby={data.needsMultiwaUrlReview ? "multiwa-url-review" : undefined}
            placeholder="https://wa.example.com"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          {data.needsMultiwaUrlReview && <>
            <p id="multiwa-url-review" className="mt-1 text-sm text-slate-600">URL tersimpan perlu diperbarui. Masukkan URL dasar gateway atau pilih hapus.</p>
            <LegacyValueReview name="clearLegacyMultiwaUrl" label="URL MultiWA" checked={clearLegacyUrl} disabled={isPending}
              onChange={checked => { setClearLegacyUrl(checked); if (checked) setUrl(""); }} />
          </>}
        </div>
        <SecretField id="multiwaApiKey" name="multiwaApiKey" label="API Key" stored={data.hasMultiwaApiKey}
          draft={apiKey} onChange={setApiKey} pending={isPending} error={apiKeyError} />
        <div>
          <label htmlFor="multiwaSessionId" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Session ID</label>
          <input id="multiwaSessionId" name="multiwaSessionId" type="text" value={sessionId} onChange={event => setSessionId(event.target.value)} disabled={isPending}
            placeholder="default"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <label className="flex min-h-11 items-start gap-3 border-t border-[var(--nc-line)] pt-3">
          <input type="checkbox" checked={readyForReminders && reminders} disabled={isPending || !readyForReminders}
            aria-describedby="whatsapp-reminder-help" className="mt-1 size-5 accent-[var(--nc-accent)]"
            onChange={event => setReminders(event.target.checked)} />
          <span>Pengingat WhatsApp 24 jam sebelum janji</span>
        </label>
        <p id="whatsapp-reminder-help" className="text-sm text-[var(--nc-muted)]">{readyForReminders
          ? "Pasien bisa memilih pengingat untuk janji yang sudah dikonfirmasi. Jika dinonaktifkan, pengingat yang masih terjadwal dibatalkan."
          : "Lengkapi URL, API Key, dan Session ID klinik untuk menawarkan pengingat kepada pasien."}</p>
        <input type="hidden" name="whatsappRemindersEnabled" value={String(readyForReminders && reminders)} />
        <button type="submit" disabled={isPending || unresolvedUrl || Boolean(apiKeyError)}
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
  hasGcalClientSecret: boolean;
}

export function GcalSettingsForm({ data }: { data: GcalData }) {
  const [clientId, setClientId] = useState(data.gcalClientId ?? "");
  const [clientSecret, setClientSecret] = useState(emptySecret);
  const [state, formAction, isPending] = useActionState(async (previous: Parameters<typeof saveGcalSettings>[0], form: FormData) => {
    const result = await saveGcalSettings(previous, form);
    if (result.success) setClientSecret(emptySecret);
    return result;
  }, { error: null, success: false });
  const secretError = data.hasGcalClientSecret && clientId.trim() !== (data.gcalClientId ?? "") && !clientSecret.value.trim() && !clientSecret.remove
    ? "Untuk mengubah Client ID, masukkan Client Secret milik client baru atau hapus kunci tersimpan."
    : null;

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
          <input id="gcalClientId" name="gcalClientId" type="text" value={clientId} onChange={event => setClientId(event.target.value)} disabled={isPending}
            placeholder="xxxx.apps.googleusercontent.com"
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
        <SecretField id="gcalClientSecret" name="gcalClientSecret" label="Client Secret" stored={data.hasGcalClientSecret}
          draft={clientSecret} onChange={setClientSecret} pending={isPending} error={secretError} />
        <button type="submit" disabled={isPending || Boolean(secretError)}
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
  paymentHoldMinutes: number;
  hasMidtransServerKey: boolean;
  midtransClientKey: string | null;
  needsMidtransClientKeyReview: boolean;
  midtransIsProd: boolean;
  hasMidtransSignatureSecretKey: boolean;
}

export function MidtransSettingsForm({ data }: { data: MidtransData }) {
  const [serverKey, setServerKey] = useState(emptySecret);
  const [clientKey, setClientKey] = useState(data.midtransClientKey ?? "");
  const [clearLegacyClientKey, setClearLegacyClientKey] = useState(false);
  const [isProduction, setIsProduction] = useState(data.midtransIsProd);
  const [holdMinutes, setHoldMinutes] = useState(String(data.paymentHoldMinutes));
  const [signatureKey, setSignatureKey] = useState(emptySecret);
  const [state, formAction, isPending] = useActionState(async (previous: Parameters<typeof saveMidtransSettings>[0], formData: FormData) => {
    const result = await saveMidtransSettings(previous, formData);
    if (result.success) {
      setServerKey(emptySecret);
      setSignatureKey(emptySecret);
      setClearLegacyClientKey(false);
    }
    return result;
  }, { error: null, success: false });
  const changingMode = isProduction !== data.midtransIsProd;
  const serverError = changingMode && data.hasMidtransServerKey && !serverKey.value.trim() && !serverKey.remove
    ? "Untuk mengganti mode, masukkan Server Key dari mode tujuan atau hapus kunci tersimpan."
    : midtransKeyError(serverKey.value, "server", isProduction);
  const clientError = midtransKeyError(clientKey, "client", isProduction);
  const unresolvedClientKey = data.needsMidtransClientKeyReview && !clientKey.trim() && !clearLegacyClientKey;
  const retainingAcrossModes = data.hasMidtransSignatureSecretKey && changingMode && !signatureKey.value.trim() && !signatureKey.remove;
  const signatureError = retainingAcrossModes ? signatureModeError : midtransSignatureInputError(signatureKey.value, signatureKey.remove);
  const matchesSaved = !serverKey.value && !serverKey.remove
    && clientKey.trim() === (data.midtransClientKey ?? "")
    && !changingMode && !signatureKey.value && !signatureKey.remove && Number(holdMinutes) === data.paymentHoldMinutes;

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

      <form action={formAction} className="space-y-3">
        <SecretField id="midtrans-server-key" name="midtransServerKey" label="Server Key" stored={data.hasMidtransServerKey}
          draft={serverKey} onChange={setServerKey} pending={isPending} error={serverError}
          placeholder={isProduction ? "Mid-server-…" : "SB-Mid-server-…"} />
        <div>
          <label htmlFor="midtrans-client-key" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Client Key (opsional)</label>
          <input id="midtrans-client-key" name="midtransClientKey" type="password" value={clientKey}
            onChange={event => setClientKey(event.target.value)} disabled={isPending || clearLegacyClientKey} autoComplete="off" spellCheck={false}
            aria-invalid={!!clientError} aria-describedby={clientError ? "midtrans-client-error midtrans-client-help" : "midtrans-client-help"}
            placeholder={isProduction ? "Mid-client-…" : "SB-Mid-client-…"}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          {clientError && <p id="midtrans-client-error" aria-live="polite" className="mt-1 text-sm text-red-700 dark:text-red-400">{clientError}</p>}
          <p id="midtrans-client-help" className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            {data.needsMidtransClientKeyReview ? "Nilai tersimpan perlu diperiksa. Masukkan Client Key untuk mode yang dipilih atau hapus nilai lama."
              : "Boleh dikosongkan jika pelanggan membayar di halaman Midtrans."}
          </p>
          {data.needsMidtransClientKeyReview && <LegacyValueReview name="clearLegacyMidtransClientKey" label="Client Key" checked={clearLegacyClientKey}
            disabled={isPending} onChange={checked => { setClearLegacyClientKey(checked); if (checked) setClientKey(""); }} />}
        </div>
        <SecretField id="midtrans-signature-key" name="midtransSignatureSecretKey" label="Signature Secret Key" stored={data.hasMidtransSignatureSecretKey}
          draft={signatureKey} onChange={setSignatureKey} pending={isPending} error={signatureError}
          hint="Salin kunci webhook dari Access Keys Midtrans. Jika kosong, NexCal memakai Server Key untuk integrasi lama." />
        <div className="space-y-1">
          <label htmlFor="payment-hold" className="block text-sm font-medium">Batas pembayaran online (menit)</label>
          <input id="payment-hold" name="paymentHoldMinutes" type="number" min={5} max={10080} required
            aria-describedby="payment-hold-help" value={holdMinutes} onChange={e => setHoldMinutes(e.target.value)}
            className="w-32 rounded-lg border px-3 py-2" />
          <p id="payment-hold-help" className="text-xs">Untuk reservasi baru. Jadwal tersedia kembali jika pembayaran melewati batas waktu.</p>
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
              onChange={event => setIsProduction(event.target.checked)} disabled={isPending} aria-label="Mode Produksi" className="peer sr-only"
            />
            <div className="peer h-6 w-11 rounded-full bg-slate-300 after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-amber-500 peer-checked:after:translate-x-full peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 dark:bg-slate-600 dark:peer-checked:bg-amber-500" />
          </label>
        </div>
        <button type="submit" disabled={isPending || unresolvedClientKey || !!serverError || !!clientError || !!signatureError}
          className="ops-primary w-full"
        >
          {isPending ? "Menyimpan..." : "Simpan Pengaturan Midtrans"}
        </button>
      </form>
    </div>
  );
}
