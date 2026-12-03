import { createHash, randomBytes } from "node:crypto";
import type { Session } from "next-auth";
import { prisma } from "./prisma";

const linkLifetimeMs = 10 * 60 * 1000;

export function calendarActor(session: Session | null) {
  if (!session?.user?.id || session.user.role === "RECEPTIONIST" || !session.loginId) return null;
  return { id: session.user.id, organizationId: session.user.organizationId, loginId: session.loginId };
}

type CalendarActor = NonNullable<ReturnType<typeof calendarActor>>;

function stateHash(actor: CalendarActor, state: string) {
  return createHash("sha256").update(JSON.stringify([actor.id, actor.organizationId, actor.loginId, state])).digest("hex");
}

export function calendarCallbackUrl() {
  return new URL("/api/gcal/callback", process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").href;
}

export const clearCalendarLink = {
  googleLinkHash: null, googleLinkVerifier: null, googleLinkExpiresAt: null,
};

export const clearCalendarConnection = {
  ...clearCalendarLink, googleAccessToken: null, googleCalendarGrantId: null, googleRefreshToken: null, googleTokenExpiry: null,
};

export async function startCalendarLink(actor: CalendarActor) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const result = await prisma.user.updateMany({
    where: { id: actor.id, organizationId: actor.organizationId, deactivatedAt: null, role: { not: "RECEPTIONIST" } },
    data: {
      googleLinkHash: stateHash(actor, state), googleLinkVerifier: verifier,
      googleLinkExpiresAt: new Date(Date.now() + linkLifetimeMs),
    },
  });
  if (!result.count) return null;
  return { state, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export async function claimCalendarLink(actor: CalendarActor, state: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(state)) return null;
  const where = { id: actor.id, organizationId: actor.organizationId, deactivatedAt: null, role: { not: "RECEPTIONIST" as const }, googleLinkHash: stateHash(actor, state) };
  const row = await prisma.user.findFirst({ where, select: { googleLinkVerifier: true } });
  if (!row?.googleLinkVerifier) return null;

  // Consume the verifier once, before calling Google. Keep the hash to fence the final write.
  const result = await prisma.user.updateMany({
    where: { ...where, googleLinkVerifier: row.googleLinkVerifier, googleLinkExpiresAt: { gt: new Date() } },
    data: { googleLinkVerifier: null },
  });
  return result.count ? { where, verifier: row.googleLinkVerifier } : null;
}
