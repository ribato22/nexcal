/** Google Calendar OAuth and delivery of managed booking events. */
import { GoogleEventHttpError, syncGoogleEvent, type GoogleEventChange } from "./google-calendar-event";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

// ============================================================
// Config — DB first, env fallback
// ============================================================

export interface GCalConfig {
  clientId: string;
  clientSecret: string;
}

/**
 * Get Google Calendar config for a given organization.
 * Priority: DB settings → env fallback.
 */
export async function getGCalConfig(organizationId?: string | null): Promise<GCalConfig> {
  if (organizationId) {
    const org = await prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { gcalClientId: true, gcalClientSecret: true },
    });
    if (org.gcalClientId && org.gcalClientSecret) {
      return { clientId: org.gcalClientId, clientSecret: org.gcalClientSecret };
    }
  }
  return { clientId: process.env.GOOGLE_CLIENT_ID || "", clientSecret: process.env.GOOGLE_CLIENT_SECRET || "" };
}

// ============================================================
// Token Refresh
// ============================================================

const calendarScope = "https://www.googleapis.com/auth/calendar";
const eventsScope = `${calendarScope}.events`;
const tokenValue = z.string().regex(/^\S+$/);
const tokenResponse = z.object({
  access_token: tokenValue,
  refresh_token: tokenValue.optional(),
  expires_in: z.number().int().positive().refine(seconds =>
    Number.isFinite(new Date(Date.now() + seconds * 1000).getTime())).optional(),
  scope: z.string().refine(scope =>
    scope.split(" ").some(value => value === eventsScope || value === calendarScope)).optional(),
});
const offlineGrant = tokenResponse.extend({ refresh_token: tokenValue });

interface CalendarGrant {
  userId: string;
  organizationId: string | null;
  grantId: string;
}

async function getValidAccessToken(grant: CalendarGrant, config: GCalConfig, rejectedToken?: string): Promise<string | null> {
  const where = { id: grant.userId, organizationId: grant.organizationId, googleCalendarGrantId: grant.grantId };
  const user = await prisma.user.findFirst({
    where,
    select: {
      googleAccessToken: true,
      googleRefreshToken: true,
      googleTokenExpiry: true,
    },
  });

  if (!user?.googleAccessToken || !user?.googleRefreshToken) return null;

  const now = new Date();
  const expiry = user.googleTokenExpiry ? new Date(user.googleTokenExpiry) : new Date(0);
  const bufferMs = 5 * 60 * 1000;

  if (expiry.getTime() - bufferMs > now.getTime() && user.googleAccessToken !== rejectedToken) {
    return user.googleAccessToken;
  }

  // Token expired — refresh it
  try {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: user.googleRefreshToken,
        grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });

    if (!response.ok) {
      console.warn(`[GCal] Token refresh failed: ${response.status}`);
      return null;
    }

    const parsed = tokenResponse.safeParse(await response.json());
    if (!parsed.success) return null;
    const tokens = parsed.data;

    // A refresh must not overwrite a disconnect, a new grant or a newer refresh.
    const saved = await prisma.user.updateMany({
      where: { ...where, ...user },
      data: {
        googleAccessToken: tokens.access_token,
        googleTokenExpiry: tokens.expires_in
          ? new Date(Date.now() + tokens.expires_in * 1000)
          : null,
        ...(tokens.refresh_token ? { googleRefreshToken: tokens.refresh_token } : {}),
      },
    });

    if (saved.count) return tokens.access_token;
    // Concurrent bookings can reuse the winning refresh on the same grant.
    const current = await prisma.user.findFirst({
      where: { ...where, googleTokenExpiry: { gt: new Date() } },
      select: { googleAccessToken: true },
    });
    return current?.googleAccessToken && current.googleAccessToken !== rejectedToken ? current.googleAccessToken : null;
  } catch {
    console.warn("[GCal] Token refresh unavailable.");
    return null;
  }
}

/** Deliver one outbox revision to the OAuth grant that first owned this event. */
export async function reconcileBookingCalendar(change: GoogleEventChange & CalendarGrant) {
  const config = await getGCalConfig(change.organizationId);
  if (!config.clientId || !config.clientSecret) throw new Error("Konfigurasi Google Calendar belum lengkap.");
  const unavailable = "Sambungan Google Calendar untuk reservasi ini tidak tersedia.";
  const accessToken = await getValidAccessToken(change, config);
  if (!accessToken) throw new Error(unavailable);
  try {
    return await syncGoogleEvent(accessToken, change);
  } catch (error) {
    if (!(error instanceof GoogleEventHttpError) || error.status !== 401) throw error;
    const refreshedToken = await getValidAccessToken(change, config, accessToken);
    if (!refreshedToken) throw new Error(unavailable);
    return syncGoogleEvent(refreshedToken, change);
  }
}

// ============================================================
// OAuth Helpers — used by API routes
// ============================================================

export function buildGoogleAuthUrl(redirectUri: string, state: string, codeChallenge: string, config: GCalConfig): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: eventsScope,
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/**
 * Exchange authorization code for tokens.
 * A fresh offline grant needs its own refresh token even when reconnecting.
 */
export async function exchangeCodeForTokens(
  code: string,
  redirectUri: string,
  verifier: string,
  config: GCalConfig,
): Promise<z.infer<typeof offlineGrant> | null> {
  if (!config.clientId || !config.clientSecret) return null;
  try {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        code_verifier: verifier,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) return null;
    const parsed = offlineGrant.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Check if Google Calendar is configured (DB or env vars present).
 */
export function isGCalConfigured(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}
