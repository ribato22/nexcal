import { isIP } from "node:net";

function publicOrigin(value) {
  const url = URL.canParse(value) ? new URL(value) : null;
  const hostname = url?.hostname.replace(/\.$/, "") ?? "";
  if (!url || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(value) || !hostname.includes(".") ||
      hostname.endsWith(".localhost") || isIP(hostname)) {
    throw new Error("Masukkan domain HTTPS klinik tanpa subpath, kredensial, query, atau fragmen.");
  }
  return url.origin;
}

async function get(url, label) {
  try {
    return await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) });
  } catch {
    throw new Error(`${label} tidak terjangkau. Periksa DNS, sertifikat TLS, port, dan reverse proxy.`);
  }
}

async function check() {
  if (process.argv.length !== 3) {
    throw new Error("Penggunaan: node scripts/check-public-https.mjs https://reservasi.domain-klinik.id");
  }
  const origin = publicOrigin(process.argv[2]);
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (configured !== undefined && configured !== origin) {
    throw new Error("Samakan NEXT_PUBLIC_APP_URL dengan origin HTTPS klinik tanpa garis miring di akhir.");
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new Error("Aktifkan verifikasi sertifikat TLS sebelum pemeriksaan.");
  }
  const readiness = await get(origin + "/api/health/ready", "Readiness");
  if (readiness.status !== 200 || !/\bno-store\b/i.test(readiness.headers.get("Cache-Control") ?? "") ||
      await readiness.text() !== "") {
    throw new Error(`Readiness NexCal gagal (HTTP ${readiness.status}). Periksa koneksi basis data dan tujuan reverse proxy.`);
  }
  console.log("Readiness NexCal lulus melalui HTTPS.");

  // Without a session or OAuth state NexCal redirects to its own configured settings origin.
  const calendarUrl = origin + "/api/gcal/callback";
  const calendar = await get(calendarUrl, "Callback Google");
  if (![302, 303, 307].includes(calendar.status) || calendar.headers.get("location") !== origin + "/admin/settings?gcal=error") {
    throw new Error(`Callback Google tidak cocok (HTTP ${calendar.status}). Periksa NEXT_PUBLIC_APP_URL pada aplikasi dan aturan proxy.`);
  }
  console.log("Authorized redirect URI Google Calendar  " + calendarUrl);

  const notificationUrl = origin + "/api/payment/callback";
  const midtrans = await get(notificationUrl, "Webhook Midtrans");
  const info = midtrans.status === 200 && await midtrans.json().catch(() => null);
  if (info?.service !== "NexCal Payment Webhook" || info.status !== "active" || info.endpoint !== "POST /api/payment/callback") {
    throw new Error(`Endpoint notifikasi Midtrans tidak dikenali (HTTP ${midtrans.status}). Periksa rute publik pada proxy.`);
  }
  console.log("Payment Notification URL Midtrans        " + notificationUrl);
}

try {
  await check();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
