import { redirectReceptionist } from "@/lib/rbac";
import Link from "next/link";
import { Suspense } from "react";
import { getDashboardStats, getTodayBookings } from "@/actions/admin-bookings";
import { getAnalytics } from "@/actions/analytics";
import { FinanceTrend } from "@/components/admin/finance-trend";
import { FirstBookingPanel } from "@/components/admin/first-booking-panel";
import { readFirstBookingGuide } from "@/lib/first-booking-guide";
import { getDashboardScope } from "@/lib/rbac";
import styles from "@/components/admin/finance.module.css";

const currency = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const rupiah = (n: number) => currency.format(n);
const date = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const month = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" });
const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false });

async function FirstBookingSection() {
  const scope = await getDashboardScope();
  if (!scope) return null;
  const guide = await readFirstBookingGuide(scope);
  return guide && <FirstBookingPanel guide={guide} />;
}

export default async function DashboardPage() {
  await redirectReceptionist();
  const [stats, appointments, analytics] = await Promise.all([getDashboardStats(), getTodayBookings(), getAnalytics()]);
  const { revenue, bookingSummary, topServices, providerPerformance } = analytics;
  const now = new Date();
  const other = revenue.currentMonth - revenue.midtrans - revenue.cashier;

  return (
    <div className={`nc-page ${styles.finance}`}>
      <header className={`nc-page-head ${styles.header}`}>
        <div><h1 className="nc-title">Dashboard</h1><p>{date.format(now)}</p></div>
        <div className={styles.headerActions}>
          <Link href="/admin/bookings?payment=REVIEW" className={styles.textLink}>
            Tinjau pembayaran{stats.paymentReviewCount > 0 && ` (${stats.paymentReviewCount})`} <span aria-hidden="true">→</span>
          </Link>
          <Link href="/admin/reports" className="nc-btn">Laporan penerimaan <span aria-hidden="true">↗</span></Link>
        </div>
      </header>

      {analytics.isOwner && stats.missingCheckoutCount > 0 && (
        <Link href="/admin/bookings?checkout=missing" className={styles.checkoutNotice}>
          <span>Tautan pembayaran belum tersedia</span>
          <span>{stats.missingCheckoutCount} reservasi <span aria-hidden="true">→</span></span>
        </Link>
      )}
      {analytics.isOwner && <Suspense fallback={null}><FirstBookingSection /></Suspense>}

      <div className={styles.overview}>
        <section className={styles.cashCard}>
          <div className={styles.cashHead}><h2>Penerimaan bruto</h2><time dateTime={now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0")}>{month.format(now)}</time></div>
          <strong className={styles.cashAmount}>{rupiah(revenue.currentMonth)}</strong>
          <p className={styles.comparison}>{revenue.growthPercent === null ? `Bulan lalu ${rupiah(revenue.previousMonth)}` : `${revenue.growthPercent > 0 ? "+" : ""}${revenue.growthPercent}% dibanding bulan lalu`}</p>
          <div className={styles.cashBreakdown}>
            {revenue.currentMonth > 0 && <div className={styles.sourceStrip} aria-hidden="true">
              {revenue.midtrans > 0 && <span data-source="midtrans" style={{ flexGrow: revenue.midtrans }} />}
              {revenue.cashier > 0 && <span data-source="cashier" style={{ flexGrow: revenue.cashier }} />}
              {other > 0 && <span data-source="other" style={{ flexGrow: other }} />}
            </div>}
            <dl className={styles.cashSources}>
              <div><dt><i data-source="midtrans" />Midtrans</dt><dd>{rupiah(revenue.midtrans)}</dd></div>
              <div><dt><i data-source="cashier" />Kasir</dt><dd>{rupiah(revenue.cashier)}</dd></div>
              {other !== 0 && <div><dt><i data-source="other" />Lainnya</dt><dd>{rupiah(other)}</dd></div>}
            </dl>
          </div>
        </section>
        <dl className={styles.metrics}>
          <div><dt>Jadwal hari ini</dt><dd>{stats.todayCount}</dd><small>Reservasi aktif</small></div>
          <div><dt>Menunggu konfirmasi</dt><dd>{stats.pendingCount}</dd><Link href="/admin/bookings?status=PENDING">Periksa reservasi <span aria-hidden="true">→</span></Link></div>
          <div><dt>Belum lunas</dt><dd>{revenue.unpaidCount}</dd><small>{revenue.paidCount} lunas bulan ini</small></div>
          <div><dt>Reservasi selesai</dt><dd>{bookingSummary.totalCompleted}</dd><small>{stats.completedThisWeek} diperbarui minggu ini</small></div>
        </dl>
      </div>

      <div className={styles.activity}>
        <section className={`${styles.panel} ${styles.agendaPanel}`}>
          <div className={styles.agendaHeading}>
            <div className={styles.calendarDay} aria-hidden="true"><span>{new Intl.DateTimeFormat("id-ID", { month: "short" }).format(now)}</span><strong>{now.getDate()}</strong></div>
            <div className={styles.sectionHead}><div><h2>Agenda hari ini</h2><p>{appointments.length} reservasi · {clock.resolvedOptions().timeZone}</p></div></div>
          </div>
          {appointments.length === 0 ? (
            <p className={styles.agendaEmpty}>Belum ada reservasi hari ini.</p>
          ) : (
            <ol className={styles.agenda}>{appointments.map(b => <li key={b.id}>
              <time dateTime={b.startTime.toISOString()}>{clock.format(b.startTime)}</time><div><strong>{b.patientName}</strong><small>{b.serviceType.name} · {b.serviceType.duration} menit</small><small>{b.status === "CONFIRMED" ? "Dikonfirmasi" : "Menunggu"}</small></div>
            </li>)}</ol>
          )}
          <Link href="/admin/bookings" className={styles.textLink}>Semua reservasi <span aria-hidden="true">→</span></Link>
        </section>
        <FinanceTrend days={analytics.dailyTrend} />
      </div>

      <div className={styles.lower}>
        <section className={styles.panel}>
          <div className={styles.sectionHead}><div><h2>Layanan terpopuler</h2><p>{month.format(now)}</p></div></div>
          {topServices.length ? <table className={styles.simpleTable}><thead><tr><th>Layanan</th><th>Reservasi</th><th>Penerimaan</th></tr></thead>
            <tbody>{topServices.map(s => <tr key={s.serviceId}><td>{s.serviceName}</td><td>{s.bookingCount}</td><td>{rupiah(s.revenue)}</td></tr>)}</tbody>
          </table> : <p className={styles.emptyText}>Belum ada aktivitas layanan bulan ini.</p>}
        </section>
        {analytics.isOwner && <section className={styles.panel}>
          <div className={styles.sectionHead}><div><h2>Kinerja staf</h2><p>{month.format(now)}</p></div></div>
          {providerPerformance.length ? <table className={styles.simpleTable}><thead><tr><th>Staf</th><th>Reservasi</th><th>Selesai</th><th>Penerimaan</th></tr></thead>
            <tbody>{providerPerformance.map(p => <tr key={p.userId}><td>{p.userName}</td><td>{p.bookingCount}</td><td>{p.completedCount}</td><td>{rupiah(p.revenue)}</td></tr>)}</tbody>
          </table> : <p className={styles.emptyText}>Belum ada aktivitas staf bulan ini.</p>}
        </section>}
      </div>
      <p className={styles.footnote}>Riwayat reservasi: {bookingSummary.totalCancelled} dibatalkan · {bookingSummary.totalNoShow} tidak hadir · {bookingSummary.cancellationRate}% dari reservasi yang telah berakhir.</p>
    </div>
  );
}
