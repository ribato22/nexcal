"use server";

import { auth } from "@/lib/auth";
import { getGCalConfig } from "@/lib/gcal";
import { clearCalendarLink } from "@/lib/gcal-link";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";

/**
 * Get current Google Calendar connection status for the logged-in user.
 * Checks if GCal is configured at the org level (DB) or via env vars,
 * and whether the user has connected their personal Gmail.
 */
export async function getGCalStatus(): Promise<{
  connected: boolean;
  configured: boolean;
}> {
  const session = await auth();
  if (!session?.user?.id || session.user.role === "RECEPTIONIST") return { connected: false, configured: false };

  const user = await prisma.user.findUnique({
    where: { id: session.user.id, organizationId: session.user.organizationId },
    select: { googleRefreshToken: true, organizationId: true },
  });
  if (!user) return { connected: false, configured: false };
  const config = await getGCalConfig(user.organizationId);

  return {
    connected: !!user.googleRefreshToken,
    configured: !!(config.clientId && config.clientSecret),
  };
}

/** Disconnect Google Calendar (remove tokens for current user) */
export async function disconnectGCal(): Promise<{ success: boolean }> {
  const session = await auth();
  if (!session?.user?.id || session.user.role === "RECEPTIONIST") return { success: false };

  const result = await prisma.user.updateMany({
    where: { id: session.user.id, organizationId: session.user.organizationId },
    data: {
      ...clearCalendarLink,
      googleAccessToken: null,
      googleCalendarGrantId: null,
      googleRefreshToken: null,
      googleTokenExpiry: null,
    },
  });

  revalidatePath("/admin/settings");
  return { success: result.count === 1 };
}
