import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { auth } from "@/lib/auth";
import { exchangeCodeForTokens, getGCalConfig } from "@/lib/gcal";
import { calendarActor, calendarCallbackUrl, claimCalendarLink, clearCalendarLink } from "@/lib/gcal-link";
import { prisma } from "@/lib/prisma";

function returnToSettings(status: "connected" | "denied" | "error") {
  return NextResponse.redirect(new URL(`/admin/settings?gcal=${status}`, calendarCallbackUrl()), {
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export async function GET(request: NextRequest) {
  const actor = calendarActor(await auth());
  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  if (!actor || !state) return returnToSettings("error");

  const claim = await claimCalendarLink(actor, state);
  if (!claim) return returnToSettings("error");

  const code = params.get("code");
  if (params.has("error") || !code) {
    await prisma.user.updateMany({ where: claim.where, data: clearCalendarLink });
    return returnToSettings(params.get("error") === "access_denied" ? "denied" : "error");
  }

  const config = await getGCalConfig(actor.organizationId);
  const tokens = await exchangeCodeForTokens(code, calendarCallbackUrl(), claim.verifier, config);
  if (!tokens) {
    await prisma.user.updateMany({ where: claim.where, data: clearCalendarLink });
    return returnToSettings("error");
  }

  // A newer consent, disconnect or membership change during the exchange wins.
  const saved = await prisma.user.updateMany({
    where: { ...claim.where, googleLinkExpiresAt: { gt: new Date() } },
    data: {
      ...clearCalendarLink,
      googleAccessToken: tokens.access_token,
      googleCalendarGrantId: randomUUID(),
      googleRefreshToken: tokens.refresh_token,
      googleTokenExpiry: tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null,
    },
  });
  return returnToSettings(saved.count ? "connected" : "error");
}
