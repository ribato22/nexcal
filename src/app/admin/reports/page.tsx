import type { Metadata } from "next";
import Link from "next/link";
import { format } from "date-fns";
import { getReceiptReport } from "@/actions/analytics";
import { receiptSourceLabel } from "@/lib/payment/receipt-report";
import styles from "@/components/admin/finance.module.css";

export const metadata: Metadata = { title: "Laporan penerimaan" };

const currency = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const date = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" });
const month = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" });
const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const timezone = clock.resolvedOptions().timeZone;

function reportUrl(period: string, booking = "", page = 1) {
  const query = new URLSearchParams({ period });
  if (booking) query.set("booking", booking);
  if (page > 1) query.set("page", String(page));
  return `/admin/reports?${query}`;
}

type Search = { period?: string; booking?: string; page?: string };

export default async function ReceiptReportPage({ searchParams }: { searchParams: Promise<Search> }) {
  const query = await searchParams;
  const booking = typeof query.booking === "string" ? query.booking : "";
  const report = await getReceiptReport(typeof query.period === "string" ? query.period : "", booking, Number(query.page ?? 1));
  const periodLabel = (report.daily ? date : month).format(report.start);
  const activeMonth = report.period.slice(0, 7);
  const today = format(new Date(), "yyyy-MM-dd");
  const day = report.daily ? report.period : today.startsWith(activeMonth) ? today : `${activeMonth}-01`;
  const bySource = new Map(report.sources.map(s => [s.source, s]));
  const sourceKeys = ["MIDTRANS", "MANUAL", ...report.sources.map(s => s.source).filter(s => s !== "MIDTRANS" && s !== "MANUAL")];
  const exportParams = new URLSearchParams({ period: report.period });
  if (booking) exportParams.set("booking", booking);

  return (
    <div className={`nc-page ${styles.finance}`}>
      <header className={`nc-page-head ${styles.header}`}>
        <div><h1 className="nc-title">Laporan penerimaan</h1><p>Kas masuk bruto menurut tanggal pembayaran.</p></div>
        <Link href="/admin/dashboard" className={styles.textLink}>Ke dashboard <span aria-hidden="true">↗</span></Link>
      </header>

      <section className={styles.reportOverview} aria-label="Ringkasan penerimaan">
        <div className={styles.filters}>
          <div className={styles.switch} aria-label="Periode laporan" role="group">
            <Link href={reportUrl(activeMonth, booking)} aria-current={!report.daily ? "page" : undefined}>Bulanan</Link>
            <Link href={reportUrl(day, booking)} aria-current={report.daily ? "page" : undefined}>Harian</Link>
          </div>
          <form method="get" action="/admin/reports" className={styles.dateForm}>
            {booking && <input type="hidden" name="booking" value={booking} />}
            <label htmlFor="receipt-period">{report.daily ? "Tanggal" : "Bulan"}</label>
            <input key={report.period} id="receipt-period" name="period" type={report.daily ? "date" : "month"} defaultValue={report.period} required />
            <button type="submit">Terapkan</button>
          </form>
        </div>
        {booking && <div className={styles.focusBooking}>
          <div><span>Reservasi terpilih</span><strong>{report.rows[0]?.booking.patientName}</strong><small>#{booking}</small></div>
          <Link href={reportUrl(report.period)}>Tampilkan semua reservasi</Link>
        </div>}
        <div className={styles.reportSummary}>
          <section className={styles.reportTotal}>
            <h2>Total penerimaan bruto</h2><strong>{currency.format(report.total)}</strong>
            <p>{periodLabel} · {report.count} penerimaan</p>
          </section>
          {sourceKeys.map(key => {
            const source = bySource.get(key);
            return <div key={key} className={styles.sourceTotal}>
              <div><span className={styles.sourceMark} data-source={key} aria-hidden="true" />{receiptSourceLabel(key)}</div>
              <strong>{currency.format(source?.amount ?? 0)}</strong>
              <p>{source?.count ?? 0} penerimaan</p>
            </div>;
          })}
        </div>
      </section>
      <section className={styles.ledger}>
        <div className={styles.ledgerHead}>
          <div><h2>Rincian penerimaan</h2><p>{periodLabel} · Zona waktu {timezone}</p></div>
          {report.daily && <a className={styles.exportLink} href={`/api/reports/receipts?${exportParams}`} download>
            {booking ? "Unduh CSV reservasi" : "Unduh CSV harian"}
          </a>}
        </div>
        {report.rows.length === 0 ? <div className={styles.emptyText}>Belum ada penerimaan bertanggal pada periode ini.</div> :
          <table role="table" className={styles.receiptTable}>
            <caption className="sr-only">Penerimaan {periodLabel}, zona waktu {timezone}</caption>
            <thead role="rowgroup"><tr role="row"><th scope="col">Waktu diterima</th><th scope="col">Reservasi</th><th scope="col">Sumber</th><th scope="col">Nominal</th></tr></thead>
            <tbody role="rowgroup">{report.rows.map(r => <tr role="row" key={r.id}>
              <td role="cell">{r.receivedAt && <time dateTime={r.receivedAt.toISOString()}>{date.format(r.receivedAt)} <small>{clock.format(r.receivedAt)}</small></time>}</td>
              <td role="cell"><strong>{r.booking.patientName}</strong><small>{r.booking.serviceType.name}</small>
                <Link href={reportUrl(report.period, r.bookingId)} title={`Lihat penerimaan reservasi ${r.bookingId}`} aria-label={`Lihat penerimaan reservasi ${r.bookingId}`}>#{r.bookingId.slice(-9)} <span aria-hidden="true">↗</span></Link></td>
              <td role="cell"><span className={styles.sourceName}><span className={styles.sourceMark} data-source={r.source} aria-hidden="true" />{receiptSourceLabel(r.source)}</span></td>
              <td role="cell">{currency.format(r.amount)}</td>
            </tr>)}</tbody>
          </table>}
        {report.pageCount > 1 && <nav className={styles.pagination} aria-label="Halaman penerimaan">
          <span>Halaman {report.page} dari {report.pageCount}</span>
          {report.page > 1 && <Link href={reportUrl(report.period, booking, report.page - 1)}>Sebelumnya</Link>}
          {report.page < report.pageCount && <Link href={reportUrl(report.period, booking, report.page + 1)}>Berikutnya</Link>}
        </nav>}
      </section>
      <p className={styles.footnote}>Nominal bruto sebelum biaya dan pengembalian dana. Penerimaan historis tanpa tanggal dikecualikan dari laporan periode.</p>
    </div>
  );
}
