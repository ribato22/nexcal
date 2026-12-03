"use server";

import type { Organization, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { calendarFeedUrl } from "@/lib/calendar-feed-download";
import { subscriptionHashFromUrl } from "@/lib/calendar-subscription";
import { getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { midtransKeyError, midtransSignatureInputError, signatureModeError } from "@/lib/payment/midtrans-key";

export async function saveCalendarFeed(
  _prevState: { error: string | null; success: boolean },
  formData: FormData,
): Promise<{ error: string | null; success: boolean }> {
  const session = await auth();
  if (!session?.user?.id || session.user.role === "RECEPTIONIST") return { error: "Silakan masuk kembali.", success: false };

  const value = formData.get("calendarFeedUrl");
  const remove = formData.get("remove") === "true";
  let url: string | null = null;
  if (!remove) {
    try {
      if (typeof value !== "string" || value.length > 2048) throw new Error("Invalid URL");
      const feed = calendarFeedUrl(value);
      const subscription = subscriptionHashFromUrl(feed);
      if (subscription && await prisma.user.count({ where: { id: session.user.id, calendarSubscriptionHash: subscription } })) {
        return { error: "Tautan ini berisi reservasi NexCal Anda sendiri. Gunakan kalender eksternal lain untuk memblokir waktu sibuk.", success: false };
      }
      url = feed.href;
    } catch {
      return { error: "Masukkan tautan ICS publik dengan HTTPS atau webcal://.", success: false };
    }
    try {
      await getCalendarBusyPeriods(url, new Date(), 0, true);
    } catch {
      return { error: "Tautan ICS tidak dapat dibaca. Periksa tautan dan pengaturan publikasi kalender.", success: false };
    }
  }

  try {
    await prisma.user.update({
      where: { id: session.user.id, deactivatedAt: null },
      data: { calendarFeedUrl: url },
    });
  } catch {
    return { error: "Gagal menyimpan kalender eksternal.", success: false };
  }
  revalidatePath("/admin/settings");
  return { error: null, success: true };
}

type Feedback = { error: string | null; success: boolean };
type PublicOrgSettings = Pick<Organization,
  "id" | "name" | "multiwaUrl" | "multiwaSessionId" | "whatsappRemindersEnabled" | "gcalClientId" | "midtransClientKey" | "midtransIsProd" | "paymentHoldMinutes"
> & {
  hasMultiwaApiKey: boolean;
  hasGcalClientSecret: boolean;
  hasMidtransServerKey: boolean;
  hasMidtransSignatureSecretKey: boolean;
  needsMidtransClientKeyReview: boolean;
  needsMultiwaUrlReview: boolean;
};

function multiwaUrlIsSafe(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username && !url.password && !/[?#]/.test(value);
  } catch {
    return false;
  }
}

function needsClientKeyReview(key: string | null): boolean {
  if (!key) return false;
  return !key.trim() || midtransKeyError(key, "client", key.trim().startsWith("Mid-client-")) !== null;
}

async function ownerScope() {
  const user = (await auth())?.user;
  if (!user?.id || user.role !== "OWNER" || !user.organizationId) return null;
  return { userId: user.id, orgId: user.organizationId };
}

export async function getOrgSettings(): Promise<PublicOrgSettings | null> {
  const scope = await ownerScope();
  if (!scope) return null;

  // Select flags instead of the contents of secret columns.
  const [settings] = await prisma.$queryRaw<Omit<PublicOrgSettings, "needsMidtransClientKeyReview" | "needsMultiwaUrlReview">[]>`
    SELECT o.id, o.name, o.multiwa_url AS "multiwaUrl", o.multiwa_session_id AS "multiwaSessionId",
           o.whatsapp_reminders_enabled AS "whatsappRemindersEnabled",
           o.gcal_client_id AS "gcalClientId", o.midtrans_client_key AS "midtransClientKey",
           o.midtrans_is_prod AS "midtransIsProd", o.payment_hold_minutes AS "paymentHoldMinutes",
           NULLIF(o.multiwa_api_key, '') IS NOT NULL AS "hasMultiwaApiKey",
           NULLIF(o.gcal_client_secret, '') IS NOT NULL AS "hasGcalClientSecret",
           NULLIF(o.midtrans_server_key, '') IS NOT NULL AS "hasMidtransServerKey",
           NULLIF(o.midtrans_signature_secret_key, '') IS NOT NULL AS "hasMidtransSignatureSecretKey"
      FROM organizations o JOIN users u ON u.organization_id = o.id
     WHERE o.id = ${scope.orgId} AND u.id = ${scope.userId} AND u.role = 'OWNER'
  `;
  if (!settings) return null;
  // Legacy public fields can contain a misplaced server key or URL credentials.
  const needsMidtransClientKeyReview = needsClientKeyReview(settings.midtransClientKey);
  const needsMultiwaUrlReview = Boolean(settings.multiwaUrl && !multiwaUrlIsSafe(settings.multiwaUrl));
  return {
    ...settings,
    midtransClientKey: needsMidtransClientKeyReview ? null : settings.midtransClientKey,
    multiwaUrl: needsMultiwaUrlReview ? null : settings.multiwaUrl,
    needsMidtransClientKeyReview, needsMultiwaUrlReview,
  };
}

async function saveOwnerSettings(
  failureMessage: string,
  save: (tx: Prisma.TransactionClient, orgId: string) => Promise<string | null>,
): Promise<Feedback> {
  const unauthorized = "Hanya pemilik organisasi yang dapat mengubah pengaturan ini.";
  try {
    const scope = await ownerScope();
    if (!scope) return { error: unauthorized, success: false };
    const error = await prisma.$transaction(async tx => {
      // Serialize edits and hold the owner's current membership while applying them.
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT o.id FROM organizations o JOIN users u ON u.organization_id = o.id
         WHERE o.id = ${scope.orgId} AND u.id = ${scope.userId} AND u.role = 'OWNER'
         FOR UPDATE OF o FOR SHARE OF u
      `;
      return rows.length ? save(tx, scope.orgId) : unauthorized;
    });
    if (error) return { error, success: false };
    revalidatePath("/admin/settings");
    return { error: null, success: true };
  } catch {
    return { error: failureMessage, success: false };
  }
}

const formFlag = z.enum(["true", "false"]).nullable().transform(value => value === "true");

const multiwaSchema = z.object({
  url: z.string().trim().url().or(z.literal("")),
  key: z.string().trim(),
  sessionId: z.string().trim(),
  reminders: z.enum(["true", "false"]).nullable(),
  remove: formFlag,
  clearLegacyUrl: formFlag,
});

export async function saveMultiwaSettings(_previous: Feedback, form: FormData): Promise<Feedback> {
  return saveOwnerSettings("Gagal menyimpan pengaturan MultiWA.", async (tx, orgId) => {
    const parsed = multiwaSchema.safeParse({
      url: form.get("multiwaUrl") ?? "", key: form.get("multiwaApiKey") ?? "",
      sessionId: form.get("multiwaSessionId") ?? "", remove: form.get("removeMultiwaApiKey"),
      clearLegacyUrl: form.get("clearLegacyMultiwaUrl"),
      reminders: form.get("whatsappRemindersEnabled"),
    });
    if (!parsed.success) return "Data pengaturan MultiWA tidak valid. Periksa URL tujuan.";
    const { url, key, sessionId, remove, clearLegacyUrl } = parsed.data;
    if (url && !multiwaUrlIsSafe(url)) return "Gunakan URL HTTP atau HTTPS tanpa kredensial, parameter kueri, atau fragmen.";
    if (url && clearLegacyUrl) return "Pilih ganti atau hapus URL MultiWA.";
    if (key && remove) return "Pilih ganti atau hapus API Key.";
    const stored = await tx.organization.findUniqueOrThrow({
      where: { id: orgId }, select: { multiwaUrl: true, multiwaApiKey: true, whatsappRemindersEnabled: true },
    });
    const legacyUrl = Boolean(stored.multiwaUrl && !multiwaUrlIsSafe(stored.multiwaUrl));
    if (clearLegacyUrl && !legacyUrl) return "URL MultiWA sudah berubah. Muat ulang halaman.";
    if (!url && !clearLegacyUrl && legacyUrl) {
      return "Masukkan URL MultiWA pengganti atau pilih hapus URL lama.";
    }
    if (stored.multiwaApiKey && (url || null) !== stored.multiwaUrl && !key && !remove) {
      return "Untuk mengganti URL MultiWA, masukkan API Key untuk tujuan baru atau hapus kunci tersimpan.";
    }
    const ready = Boolean(url && sessionId && !remove && (key || stored.multiwaApiKey?.trim()));
    if (parsed.data.reminders === "true" && !ready) {
      return "Lengkapi URL, API Key, dan Session ID MultiWA untuk mengaktifkan pengingat.";
    }
    const reminders = parsed.data.reminders === null ? stored.whatsappRemindersEnabled : parsed.data.reminders === "true";
    await tx.organization.update({
      where: { id: orgId }, select: { id: true },
      data: { multiwaUrl: url || null, multiwaApiKey: remove ? null : key || undefined, multiwaSessionId: sessionId || null,
        whatsappRemindersEnabled: ready && reminders },
    });
    return null;
  });
}

const gcalSchema = z.object({ clientId: z.string().trim(), secret: z.string().trim(), remove: formFlag });

export async function saveGcalSettings(_previous: Feedback, form: FormData): Promise<Feedback> {
  return saveOwnerSettings("Gagal menyimpan pengaturan Google Calendar.", async (tx, orgId) => {
    const parsed = gcalSchema.safeParse({
      clientId: form.get("gcalClientId") ?? "", secret: form.get("gcalClientSecret") ?? "",
      remove: form.get("removeGcalClientSecret"),
    });
    if (!parsed.success) return "Data pengaturan Google Calendar tidak valid.";
    const { clientId, secret, remove } = parsed.data;
    if (secret && remove) return "Pilih ganti atau hapus Client Secret.";
    const stored = await tx.organization.findUniqueOrThrow({
      where: { id: orgId }, select: { gcalClientId: true, gcalClientSecret: true },
    });
    if (stored.gcalClientSecret && stored.gcalClientId !== (clientId || null) &&
        (!secret || secret === stored.gcalClientSecret) && !remove) {
      return "Untuk mengganti Client ID, masukkan Client Secret milik client baru atau hapus kunci tersimpan.";
    }
    await tx.organization.update({
      where: { id: orgId }, select: { id: true },
      data: { gcalClientId: clientId || null, gcalClientSecret: remove ? null : secret || undefined },
    });
    return null;
  });
}

const midtransSchema = z.object({
  server: z.string().trim(),
  client: z.string().trim(),
  production: formFlag,
  signature: z.string().trim(),
  removeServer: formFlag,
  removeSignature: formFlag,
  clearLegacyClient: formFlag,
});

export async function saveMidtransSettings(_previous: Feedback, form: FormData): Promise<Feedback> {
  return saveOwnerSettings("Gagal menyimpan pengaturan Midtrans.", async (tx, orgId) => {
    const minutes = form.has("paymentHoldMinutes") ? Number(form.get("paymentHoldMinutes")) : undefined;
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 5 || minutes > 10080))
      return "Masukkan batas pembayaran antara 5 dan 10.080 menit.";
    const parsed = midtransSchema.safeParse({
      server: form.get("midtransServerKey") ?? "", client: form.get("midtransClientKey") ?? "",
      production: form.get("midtransIsProd"), signature: form.get("midtransSignatureSecretKey") ?? "",
      removeServer: form.get("removeMidtransServerKey"), removeSignature: form.get("removeMidtransSignatureSecretKey"),
      clearLegacyClient: form.get("clearLegacyMidtransClientKey"),
    });
    if (!parsed.success) return "Data pengaturan Midtrans tidak valid.";
    const { server, client, production, signature, removeServer, removeSignature, clearLegacyClient } = parsed.data;
    if (server && removeServer) return "Pilih ganti atau hapus Server Key.";
    if (client && clearLegacyClient) return "Pilih ganti atau hapus Client Key.";
    const stored = await tx.organization.findUniqueOrThrow({
      where: { id: orgId }, select: {
        midtransIsProd: true, midtransServerKey: true, midtransClientKey: true, midtransSignatureSecretKey: true,
      },
    });
    const legacyClient = needsClientKeyReview(stored.midtransClientKey);
    if (clearLegacyClient && !legacyClient) return "Client Key sudah berubah. Muat ulang halaman.";
    if (!client && !clearLegacyClient && legacyClient) {
      return "Masukkan Client Key pengganti atau pilih hapus nilai lama.";
    }
    if (production !== stored.midtransIsProd && stored.midtransServerKey && !server && !removeServer) {
      return "Untuk mengganti mode, masukkan Server Key dari mode tujuan atau hapus kunci tersimpan.";
    }
    const effectiveServer = removeServer ? "" : server || stored.midtransServerKey || "";
    const keyError = midtransKeyError(effectiveServer, "server", production)
      ?? midtransKeyError(client, "client", production) ?? midtransSignatureInputError(signature, removeSignature);
    if (keyError) return keyError;
    if (production !== stored.midtransIsProd && stored.midtransSignatureSecretKey &&
        (!signature || signature === stored.midtransSignatureSecretKey) && !removeSignature) return signatureModeError;

    await tx.organization.update({
      where: { id: orgId }, select: { id: true },
      data: {
        midtransServerKey: removeServer ? null : server || undefined,
        midtransClientKey: client || null,
        midtransIsProd: production,
        paymentHoldMinutes: minutes,
        midtransSignatureSecretKey: removeSignature ? null : signature || undefined,
      },
    });
    return null;
  });
}
