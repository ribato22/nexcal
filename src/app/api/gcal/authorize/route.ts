import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { buildGoogleAuthUrl, getGCalConfig } from "@/lib/gcal";
import { calendarActor, calendarCallbackUrl, startCalendarLink } from "@/lib/gcal-link";

export async function GET() {
  const actor = calendarActor(await auth());
  if (!actor) return NextResponse.json({ error: "Silakan masuk terlebih dahulu." }, { status: 401 });

  const config = await getGCalConfig(actor.organizationId);
  if (!config.clientId || !config.clientSecret) {
    return NextResponse.json({ error: "Isi Client ID dan Client Secret Google Calendar di Pengaturan." }, { status: 503 });
  }
  const attempt = await startCalendarLink(actor);
  if (!attempt) return NextResponse.json({ error: "Silakan masuk kembali." }, { status: 403 });

  const consentUrl = buildGoogleAuthUrl(calendarCallbackUrl(), attempt.state, attempt.challenge, config);
  return NextResponse.redirect(consentUrl, {
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
