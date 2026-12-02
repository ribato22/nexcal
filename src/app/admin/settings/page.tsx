import "@/components/admin/operations.css";
import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { getGCalStatus } from "@/actions/gcal";
import { getOrgSettings } from "@/actions/settings";
import { getOutboundWebhookSettings } from "@/actions/outbound-webhook";
import { OutboundWebhookCard } from "@/components/admin/outbound-webhook-card";
import { prisma } from "@/lib/prisma";
import { GCalCard } from "@/components/admin/gcal-card";
import { CalendarSubscriptionCard } from "@/components/admin/calendar-subscription-card";
import { CalendarFeedForm, MultiwaSettingsForm, GcalSettingsForm, MidtransSettingsForm } from "@/components/admin/settings-forms";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ gcal?: string }>;
}) {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if (session.user.role === "RECEPTIONIST") redirect("/admin/bookings");

  const params = await searchParams;
  const isOwner = session.user.role === "OWNER";

  // Fetch org settings (OWNER only) + GCal OAuth status (ALL roles)
  const [orgSettings, webhook, gcalStatus, user] = await Promise.all([
    isOwner ? getOrgSettings() : null,
    isOwner ? getOutboundWebhookSettings() : null,
    getGCalStatus(),
    prisma.user.findUnique({ where: { id: session.user.id, organizationId: session.user.organizationId },
      select: { calendarFeedUrl: true, calendarSubscriptionHash: true } }),
  ]);

  return (
    <div className="nc-page ops-page">
      <header className="ops-header"><div><h1 className="nc-title">Pengaturan</h1>
        <p>{isOwner ? "Hubungkan kalender pribadi dan kelola integrasi organisasi." : "Kelola sambungan kalender pribadi Anda."}</p></div></header>
      {params.gcal === "connected" && gcalStatus.connected && <p role="status" className="ops-notice">Google Calendar berhasil terhubung.</p>}
      {params.gcal === "disconnected" && !gcalStatus.connected && <p role="status" className="ops-notice">Sambungan Google Calendar telah diputus.</p>}
      {params.gcal === "disconnect-error" && <p role="alert" className="ops-notice danger">Sambungan belum dapat diputus. Muat ulang pengaturan dan coba lagi.</p>}
      {params.gcal === "denied" && <p role="status" className="ops-notice">Koneksi Google Calendar dibatalkan.</p>}
      {params.gcal === "error" && <p role="alert" className="ops-notice danger">Penyambungan Google Calendar belum selesai. Mulai lagi dari akun NexCal Anda.</p>}
      <section className="ops-settings-group" aria-labelledby="personal-heading">
        <div className="ops-section-title"><h2 id="personal-heading">Kalender pribadi</h2>
          <p>Pengaturan ini berlaku untuk akun Anda.</p></div>
        <div className="ops-settings-cards">
          <GCalCard connected={gcalStatus.connected} configured={gcalStatus.configured} />
          <CalendarFeedForm connected={Boolean(user?.calendarFeedUrl)} />
          <CalendarSubscriptionCard currentHash={user?.calendarSubscriptionHash ?? null} />
        </div>
      </section>
      {isOwner && orgSettings && (
        <section className="ops-settings-group" aria-labelledby="org-heading">
          <div className="ops-section-title"><h2 id="org-heading">Integrasi organisasi</h2>
            <p>Kelola pembayaran, notifikasi, kalender, dan otomasi untuk tim Anda.</p></div>
          <div className="ops-settings-cards">
            <div className="ops-settings-stack">
              <MidtransSettingsForm data={{
                paymentHoldMinutes: orgSettings.paymentHoldMinutes,
                hasMidtransServerKey: orgSettings.hasMidtransServerKey,
                midtransClientKey: orgSettings.midtransClientKey,
                needsMidtransClientKeyReview: orgSettings.needsMidtransClientKeyReview,
                midtransIsProd: orgSettings.midtransIsProd,
                hasMidtransSignatureSecretKey: orgSettings.hasMidtransSignatureSecretKey,
              }} />
              {webhook && <OutboundWebhookCard {...webhook} />}
            </div>
            <div className="ops-settings-stack">
              <MultiwaSettingsForm data={{
                whatsappRemindersEnabled: orgSettings.whatsappRemindersEnabled,
                multiwaUrl: orgSettings.multiwaUrl,
                needsMultiwaUrlReview: orgSettings.needsMultiwaUrlReview,
                hasMultiwaApiKey: orgSettings.hasMultiwaApiKey,
                multiwaSessionId: orgSettings.multiwaSessionId,
              }} />
              <GcalSettingsForm data={{
                gcalClientId: orgSettings.gcalClientId,
                hasGcalClientSecret: orgSettings.hasGcalClientSecret,
              }} />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
