"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { publicHttpsUrl } from "@/lib/public-https";

type Feedback = { error: string | null; message: string | null };
type Settings = {
  host: string | null;
  latest: { type: string; state: "pending" | "delivered" | "failed"; attempts: number } | null;
};

export async function getOutboundWebhookSettings(): Promise<Settings> {
  const empty = { host: null, latest: null };
  const userId = (await auth())?.user?.id;
  if (!userId) return empty;
  const endpoint = await prisma.outboundWebhook.findFirst({
    where: { organization: { members: { some: { id: userId, role: "OWNER" } } } },
    select: {
      url: true,
      deliveries: { take: 1, orderBy: { sequence: "desc" }, select: { eventType: true, state: true, attempts: true } },
    },
  });
  if (!endpoint) return empty;
  const [delivery] = endpoint.deliveries;
  return {
    host: new URL(endpoint.url).hostname,
    latest: delivery ? {
      type: delivery.eventType, attempts: delivery.attempts,
      state: delivery.state === "delivered" || delivery.state === "failed" ? delivery.state : "pending",
    } : null,
  };
}

export async function manageOutboundWebhook(_previous: Feedback, form: FormData): Promise<Feedback> {
  const userId = (await auth())?.user?.id;
  const unauthorized = { error: "Hanya pemilik organisasi yang dapat mengelola webhook.", message: null };
  if (!userId) return unauthorized;
  const intent = form.get("intent");
  let url = "";
  let secret = "";
  if (intent === "save") {
    try {
      url = publicHttpsUrl(String(form.get("url") ?? "")).href;
    } catch {
      return { error: "Masukkan URL HTTPS publik untuk endpoint webhook.", message: null };
    }
    const value = form.get("secret");
    if (typeof value !== "string" || !/^[!-~]{32,256}$/.test(value)) {
      return { error: "Gunakan kunci penandatangan 32–256 karakter ASCII tanpa spasi.", message: null };
    }
    secret = value;
  } else if (intent !== "disable" && intent !== "test") {
    return { error: "Tindakan webhook tidak dikenali.", message: null };
  }
  try {
    const result = await prisma.$transaction(async tx => {
      // Serialize endpoint replacement and test delivery; recheck current organization and role.
      const [owner] = await tx.$queryRaw<{ id: string }[]>`
        SELECT o.id FROM organizations o JOIN users u ON u.organization_id = o.id
         WHERE u.id = ${userId} AND u.role = 'OWNER' FOR UPDATE OF o FOR SHARE OF u
      `;
      if (!owner) return unauthorized;
      if (intent === "test") {
        const endpoint = await tx.outboundWebhook.findUnique({ where: { organizationId: owner.id }, select: { id: true } });
        if (!endpoint) return { error: "Simpan endpoint sebelum mengirim uji.", message: null };
        await tx.webhookDelivery.create({ data: { endpointId: endpoint.id, eventType: "webhook.test" } });
        return { error: null, message: "Uji masuk antrean. Muat ulang untuk melihat hasil pengiriman." };
      }
      await tx.outboundWebhook.deleteMany({ where: { organizationId: owner.id } });
      if (intent === "disable") return { error: null, message: "Webhook dinonaktifkan." };
      await tx.outboundWebhook.create({ data: { organizationId: owner.id, url, secret } });
      return { error: null, message: "Webhook aktif untuk perubahan reservasi berikutnya." };
    });
    if (!result.error) revalidatePath("/admin/settings");
    return result;
  } catch {
    return { error: "Pengaturan webhook belum tersimpan. Coba kembali.", message: null };
  }
}
