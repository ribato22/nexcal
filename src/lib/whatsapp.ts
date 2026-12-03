import { format } from "date-fns";
import { id } from "date-fns/locale";
import { prisma } from "@/lib/prisma";
import { normalizeReminderPhone } from "./reminder-phone";

// ============================================================
// Config — DB first, env fallback
// ============================================================

const ENV_MULTIWA_API_URL = process.env.MULTIWA_API_URL || "";
const ENV_MULTIWA_API_KEY = process.env.MULTIWA_API_KEY || "";
const ENV_MULTIWA_SESSION_ID = process.env.MULTIWA_SESSION_ID || "";

const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || "NexCal";

interface WhatsAppConfig {
  apiUrl: string;
  apiKey: string;
  sessionId: string;
}

/**
 * Get WhatsApp config for a given organization.
 * Priority: DB settings → env fallback.
 */
async function getConfig(organizationId?: string | null): Promise<WhatsAppConfig> {
  if (organizationId) {
    const org = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { multiwaUrl: true, multiwaApiKey: true, multiwaSessionId: true },
    });
    if (org?.multiwaUrl && org?.multiwaApiKey && org?.multiwaSessionId) {
      return { apiUrl: org.multiwaUrl, apiKey: org.multiwaApiKey, sessionId: org.multiwaSessionId };
    }
  }
  return {
    apiUrl: ENV_MULTIWA_API_URL,
    apiKey: ENV_MULTIWA_API_KEY,
    sessionId: ENV_MULTIWA_SESSION_ID,
  };
}

export class WhatsAppDeliveryUncertainError extends Error {}
export class WhatsAppRateLimitError extends Error {}

async function sendWhatsApp(phone: string, message: string, config: WhatsAppConfig): Promise<void> {
  if (!config.apiUrl || !config.apiKey || !config.sessionId) return;

  const url = `${config.apiUrl.replace(/\/+$/, "")}/api/sessions/${encodeURIComponent(config.sessionId)}/messages/send`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": config.apiKey,
      },
      body: JSON.stringify({
        to: phone,
        text: message,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // A lost acknowledgement may follow a successful send. A blind retry could deliver twice.
    throw new WhatsAppDeliveryUncertainError("MultiWA delivery could not be verified.");
  }
  if (response.status === 408 || response.status >= 500) {
    throw new WhatsAppDeliveryUncertainError(`MultiWA delivery could not be verified (HTTP ${response.status}).`);
  }
  if (response.status === 429) throw new WhatsAppRateLimitError("MultiWA returned HTTP 429.");
  if (!response.ok) throw new Error(`MultiWA returned HTTP ${response.status}.`);
}

export const reminderConfigFields = {
  whatsappRemindersEnabled: true, multiwaUrl: true, multiwaApiKey: true, multiwaSessionId: true,
} as const;

export function clinicReminderConfig(org: {
  whatsappRemindersEnabled: boolean; multiwaUrl: string | null; multiwaApiKey: string | null; multiwaSessionId: string | null;
} | null): WhatsAppConfig | null {
  if (!org?.whatsappRemindersEnabled || !org.multiwaUrl?.trim() || !org.multiwaApiKey?.trim() || !org.multiwaSessionId?.trim()) return null;
  return { apiUrl: org.multiwaUrl, apiKey: org.multiwaApiKey, sessionId: org.multiwaSessionId };
}

export async function isWhatsAppReminderEnabled(organizationId?: string | null) {
  if (!organizationId) return false;
  const organization = await prisma.organization.findUnique({ where: { id: organizationId }, select: reminderConfigFields });
  return Boolean(clinicReminderConfig(organization));
}

export async function sendBookingReminder(phone: string, start: Date, clinic: string, config: WhatsAppConfig) {
  const when = new Intl.DateTimeFormat("id-ID", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
  }).format(start);
  await sendWhatsApp(phone, `Pengingat janji Anda di ${clinic}: ${when}.\nJika jadwal berubah, hubungi klinik.`, config);
}

// ============================================================
// Phone number normalization (Indonesian format)
// ============================================================

function normalizePhone(phone: string): string {
  let cleaned = phone.replace(/[\s\-+]/g, "");
  if (cleaned.startsWith("08")) {
    cleaned = "62" + cleaned.slice(1);
  }
  if (!cleaned.startsWith("62")) {
    cleaned = "62" + cleaned;
  }
  return cleaned;
}

// ============================================================
// Message Templates
// ============================================================

export interface BookingInfo {
  patientName: string;
  patientPhone: string;
  serviceName: string;
  providerName?: string;
  date: Date;
  startTime: string;
  duration: number;
  isVirtual?: boolean;
  status?: string;
  clinicName?: string;
  organizationId?: string | null;
  manageUrl?: string;
}

function formatDate(date: Date): string {
  return format(date, "EEEE, d MMMM yyyy", { locale: id });
}

function buildBookingReceivedMessage(info: BookingInfo): string {
  const clinic = info.clinicName || APP_NAME;
  const lines = [
    `✅ *Booking Diterima*`,
    ``,
    `Halo *${info.patientName}*,`,
    `Booking Anda telah kami terima dan sedang menunggu konfirmasi.`,
    ``,
    `📋 *Detail Booking:*`,
    `• Layanan: ${info.serviceName}`,
    `• Tanggal: ${formatDate(info.date)}`,
    `• Jam: ${info.startTime} (${info.duration} menit)`,
    ``,
    `Kami akan mengirim notifikasi setelah booking dikonfirmasi.`,
  ];
  if (info.manageUrl) {
    lines.push(``, `🔗 *Kelola Booking:* ${info.manageUrl}`);
  }
  lines.push(``, `Terima kasih! 🙏`, `— ${clinic}`);
  return lines.join("\n");
}

function buildBookingConfirmedMessage(info: BookingInfo): string {
  const clinic = info.clinicName || APP_NAME;
  const lines = [
    `🎉 *Booking Dikonfirmasi!*`,
    ``,
    `Halo *${info.patientName}*,`,
    `Booking Anda telah *dikonfirmasi*.`,
    ``,
    `📋 *Detail Booking:*`,
    `• Layanan: ${info.serviceName}`,
    ...(info.providerName ? [`• Praktisi: ${info.providerName}`] : []),
    `• Tanggal: ${formatDate(info.date)}`,
    `• Jam: ${info.startTime} (${info.duration} menit)`,
    ``,
    info.isVirtual ? `Buka portal reservasi untuk bergabung melalui Google Meet.` : `Mohon datang 10 menit sebelum jadwal.`,
  ];
  if (info.manageUrl) {
    lines.push(``, `🔗 *Kelola Booking:* ${info.manageUrl}`);
  }
  lines.push(``, `Sampai jumpa! 👋`, `— ${clinic}`);
  return lines.join("\n");
}

function buildBookingCancelledMessage(info: BookingInfo, reason?: string | null): string {
  const clinic = info.clinicName || APP_NAME;
  const lines = [
    `❌ *Booking Dibatalkan*`,
    ``,
    `Halo *${info.patientName}*,`,
    `Maaf, booking Anda telah dibatalkan.`,
    ``,
    `📋 *Detail Booking:*`,
    `• Layanan: ${info.serviceName}`,
    `• Tanggal: ${formatDate(info.date)}`,
    `• Jam: ${info.startTime}`,
  ];
  if (reason) lines.push(``, `📝 *Alasan:* ${reason}`);
  lines.push(``, `Silakan lakukan booking ulang.`, ``, `Mohon maaf. 🙏`, `— ${clinic}`);
  return lines.join("\n");
}

function buildRescheduledMessage(info: BookingInfo): string {
  return [
    "*Jadwal reservasi berubah*", "", `Halo *${info.patientName}*,`,
    `Jadwal baru untuk ${info.serviceName} ialah ${formatDate(info.date)}, pukul ${info.startTime} (${info.duration} menit).`,
    ...(info.providerName ? [`Praktisi: ${info.providerName}.`] : []),
    ...(info.status === "CONFIRMED" ? ["Reservasi Anda sudah dikonfirmasi."]
      : info.status === "PENDING" ? ["Reservasi Anda menunggu konfirmasi."] : []),
    ...(info.manageUrl ? ["", `Kelola reservasi: ${info.manageUrl}`] : []),
    "", `— ${info.clinicName || APP_NAME}`,
  ].join("\n");
}

export async function sendLifecycleWhatsApp(
  kind: "received" | "confirmed" | "rescheduled" | "cancelled", info: BookingInfo, reason?: string | null,
): Promise<void> {
  const messages = {
    received: buildBookingReceivedMessage, confirmed: buildBookingConfirmedMessage,
    rescheduled: buildRescheduledMessage, cancelled: buildBookingCancelledMessage,
  };
  const config = await getConfig(info.organizationId);
  await sendWhatsApp(normalizeReminderPhone(info.patientPhone) ?? normalizePhone(info.patientPhone), messages[kind](info, reason), config);
}
