"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { subscriptionHash } from "@/lib/calendar-subscription";
import { prisma } from "@/lib/prisma";

export async function changeCalendarSubscription(
  currentHash: string | null, operation: "issue" | "revoke",
): Promise<{ error: string } | { path: string | null; hash: string | null }> {
  const session = await auth();
  if (!session?.user?.id || session.user.role === "RECEPTIONIST") return { error: "Silakan masuk kembali." };
  if ((currentHash !== null && !/^[a-f0-9]{64}$/.test(currentHash)) ||
      (operation !== "issue" && operation !== "revoke")) return { error: "Permintaan tidak valid." };
  const filename = operation === "issue" ? randomBytes(32).toString("base64url") + ".ics" : null;
  const hash = filename ? subscriptionHash(filename) : null;
  const path = filename ? "/api/calendar/subscriptions/" + filename : null;
  const publicUrl = process.env.NEXT_PUBLIC_APP_URL;
  const link = path && publicUrl ? new URL(path, publicUrl).href : path;
  const changed = await prisma.user.updateMany({
    where: { id: session.user.id, organizationId: session.user.organizationId, deactivatedAt: null, role: { not: "RECEPTIONIST" }, calendarSubscriptionHash: currentHash },
    data: { calendarSubscriptionHash: hash },
  });
  revalidatePath("/admin/settings");
  if (changed.count !== 1) return { error: "Tautan sudah berubah. Muat ulang halaman untuk melihat status terbaru." };
  return { path: link, hash };
}
