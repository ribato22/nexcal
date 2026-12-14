import { redirectReceptionist } from "@/lib/rbac";
import type { Metadata } from "next";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import { getReceiptReport } from "@/actions/analytics";
import { cashierMethodLabel, receiptSourceLabel } from "@/lib/payment/receipt-report";
import { refundMethodLabel } from "@/lib/payment/refund-method";
import { CashDrawerComparison } from "@/components/admin/cash-drawer-comparison";
import { cashRupiah as currency, describeCashVariance } from "@/components/admin/cash-format";
import { RefundForm } from "@/components/admin/refund-form";
import styles from "@/components/admin/finance.module.css";

export const metadata: Metadata = { title: "Laporan penerimaan" };

const date = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" });
const month = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" });
const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const timezone = clock.resolvedOptions().timeZone;

function reportUrl(period: string, booking = "", page = 1, refundPage = 1) {
  const query = new URLSearchParams({ period });
  if (booking) query.set("booking", booking);
  if (page > 1) query.set("page", String(page));
  if (refundPage > 1) query.set("refundPage", String(refundPage));
  return `/admin/reports?${query}`;
}

type Search = { period?: string; booking?: string; page?: string; refundPage?: string };

export default async function ReceiptReportPage({ searchParams }: { searchParams: Promise<Search> }) {
  await redirectReceptionist();
  const query = await searchParams;
  const booking = typeof query.booking === "string" ? query.booking : "";
  const report = await getReceiptReport(typeof query.period === "string" ? query.period : "", booking, Number(query.page ?? 1), Number(query.refundPage ?? 1));
  const periodLabel = (report.daily ? date : month).format(report.start);
  const activeMonth = report.period.slice(0, 7);
  const today = format(new Date(), "yyyy-MM-dd");
  const day = report.daily ? report.period : today.startsWith(activeMonth) ? today : `${activeMonth}-01`;
  const bySource = new Map(report.sources.map(s => [s.source, s]));
  const sourceKeys = ["MIDTRANS", "MANUAL", ...report.sources.map(s => s.source).filter(s => s !== "MIDTRANS" && s !== "MANUAL")];
  const exportParams = new URLSearchParams({ period: report.period });
  if (booking) exportParams.set("booking", booking);
  const showDrawer = report.daily && report.isOwner && !booking;
  const { cashMovement } = report;
  const selected = report.selectedBooking;
  const bookingGross = selected?.receipts.reduce((sum, r) => sum + r.amount, 0) ?? 0;
  const bookingRefunds = selected?.receipts.reduce((sum, r) => sum + r.refunded, 0) ?? 0;
  const localTime = (value: Date) => format(value, "yyyy-MM-dd'T'HH:mm");
  const closingHistory = report.closingHistory;
  const awaitingReview = closingHistory?.filter(item => item.status === "needs-review") ?? [];
  const visibleHistoryCount = Math.max(5, awaitingReview.length);
  const historyRows = closingHistory && [...awaitingReview, ...closingHistory.filter(item => item.status !== "needs-review")].map(item => {
    const dayLabel = date.format(parseISO(item.period));
    const statusId = item.status === "closed" ? undefined : `status-tutup-kas-${item.period}`;
    return <li key={item.period}>
      <div><Link href={reportUrl(item.period) + "#tutup-kas-tersimpan"} aria-label={`Buka tutup kas ${dayLabel}`} aria-describedby={statusId}>
        <time dateTime={item.period}>{dayLabel}</time>
      </Link><span>{item.closedByName}</span>
        {statusId && <span id={statusId} className={styles.reviewStatus} data-status={item.status}>
          {item.status === "needs-review" ? "Perlu diperiksa" : "Sudah diperiksa"}
        </span>}
      </div>
      <strong>{describeCashVariance(BigInt(item.variance))}</strong>
    </li>;
  });

  return (
    <div className={`nc-page ${styles.finance}`}>
      <header className={`nc-page-head ${styles.header}`}>
        <div><h1 className="nc-title">Laporan penerimaan</h1><p>Penerimaan dan pengembalian menurut tanggal transaksi.</p></div>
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
          <div><span>Reservasi terpilih</span><strong>{selected?.patientName ?? "Reservasi tidak tersedia"}</strong>{selected && <small>{selected.serviceName} · #{booking}</small>}</div>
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
        <dl className={styles.reportBalance} aria-label="Rincian penerimaan bruto kasir">
          <div><dt>Tunai masuk laci</dt><dd>{currency.format(report.cashier.cash)}</dd></div>
          <div><dt>Transfer bank di kasir</dt><dd>{currency.format(report.cashier.transfer)}</dd></div>
          {report.cashier.unknown > 0 && <div><dt>Metode kasir belum tercatat</dt><dd>{currency.format(report.cashier.unknown)}</dd></div>}
        </dl>
        {report.daily && <dl className={styles.reportBalance} aria-label="Pergerakan kas tunai">
          <div><dt>Tunai keluar untuk pengembalian</dt><dd>{currency.format(cashMovement.cashOut)}</dd></div>
          <div><dt>Perubahan kas tunai tercatat</dt><dd>{currency.format(cashMovement.net)}</dd></div>
          {cashMovement.unknownReceipts > 0 && <div><dt>Penerimaan dengan metode belum tercatat</dt><dd>{currency.format(cashMovement.unknownReceipts)}</dd></div>}
          {cashMovement.unknownRefunds > 0 && <div><dt>Pengembalian dengan metode belum tercatat</dt><dd>{currency.format(cashMovement.unknownRefunds)}</dd></div>}
        </dl>}
        <dl className={styles.reportBalance} aria-label="Saldo periode">
          <div><dt>Pengembalian pada periode ini</dt><dd>{currency.format(report.refundTotal)}</dd></div>
          <div><dt>Sisa penerimaan sebelum biaya</dt><dd>{currency.format(report.net)}</dd></div>
        </dl>
      </section>
      {report.closing && <CashDrawerComparison key={report.period} period={report.period} timezone={timezone}
        closing={report.closing} netCashMovement={cashMovement.net}
        incomplete={cashMovement.unknownReceipts > 0 || cashMovement.unknownRefunds > 0} />}
      {showDrawer && report.period > today && <p className={styles.footnote}>Kas untuk tanggal ini dapat ditutup mulai {periodLabel}.</p>}
      {historyRows && <section className={styles.panel} aria-labelledby="riwayat-tutup-kas">
        <div className={styles.sectionHead}><div>
          <h2 id="riwayat-tutup-kas">Riwayat tutup kas</h2>
          {historyRows.length > 0 && <p>{awaitingReview.length > 0 && `${awaitingReview.length} tanggal perlu diperiksa · `}Selisih kas saat penutupan · {periodLabel}</p>}
        </div></div>
        {historyRows.length === 0 ? <p className={styles.emptyText}>Belum ada tutup kas untuk bulan ini.</p> : <>
          <ul className={styles.closingHistory}>{historyRows.slice(0, visibleHistoryCount)}</ul>
          {historyRows.length > visibleHistoryCount && <details className={styles.chartData}>
            <summary>Lihat {historyRows.length - visibleHistoryCount} tanggal lainnya</summary>
            <ul className={styles.closingHistory}>{historyRows.slice(visibleHistoryCount)}</ul>
          </details>}
        </>}
      </section>}
      {selected && <section className={styles.panel} aria-labelledby="saldo-reservasi">
        <div className={styles.sectionHead}><div><h2 id="saldo-reservasi">Saldo reservasi</h2><p>Penerimaan dan pengembalian di laporan Anda untuk {selected.patientName}, dari seluruh tanggal.</p></div></div>
        <dl className={styles.bookingBalance}>
          <div><dt>Bruto</dt><dd>{currency.format(bookingGross)}</dd></div>
          <div><dt>Dikembalikan</dt><dd>{currency.format(bookingRefunds)}</dd></div>
          <div><dt>Sisa sebelum biaya</dt><dd>{currency.format(bookingGross - bookingRefunds)}</dd></div>
        </dl>
        <RefundForm key={`${selected.operatorId}-${booking}`} bookingId={booking} operatorId={selected.operatorId} timezone={timezone}
          balanceToken={selected.balanceToken} excess={selected.excess} limitedBalance={selected.limitedBalance}
          receipts={selected.receipts.map(r => ({
            id: r.id, available: r.amount - r.refunded, earliest: r.receivedAt ? localTime(r.receivedAt) : "",
            label: `${r.source === "MANUAL" ? "Kasir · " + cashierMethodLabel(r.cashierMethod) : receiptSourceLabel(r.source)} · ${r.receivedAt ? date.format(r.receivedAt) : "Tanggal tidak diketahui"} · ${currency.format(r.amount)}`,
          }))} />
      </section>}
      <section className={styles.ledger}>
        <div className={styles.ledgerHead}>
          <div><h2>Rincian penerimaan</h2><p>{periodLabel} · Zona waktu {timezone}</p></div>
          {report.daily && <div className={styles.exportActions}>
            <a className={styles.exportLink} href={`/api/reports/receipts?${exportParams}&cashierMethod=1`} download>
              {booking ? "Unduh CSV reservasi" : "Unduh CSV harian"}
            </a>
            {showDrawer && <a className={styles.exportLink} href={`/api/reports/receipts?${exportParams}&kind=cash-summary`} download>Unduh CSV kas harian</a>}
          </div>}
        </div>
        {report.rows.length === 0 ? <div className={styles.emptyText}>Belum ada penerimaan bertanggal pada periode ini.</div> :
          <table role="table" className={styles.receiptTable}>
            <caption className="sr-only">Penerimaan {periodLabel}, zona waktu {timezone}</caption>
            <thead role="rowgroup"><tr role="row"><th scope="col">Waktu diterima</th><th scope="col">Reservasi</th><th scope="col">Sumber</th><th scope="col">Nominal</th></tr></thead>
            <tbody role="rowgroup">{report.rows.map(r => <tr role="row" key={r.id}>
              <td role="cell">{r.receivedAt && <time dateTime={r.receivedAt.toISOString()}>{date.format(r.receivedAt)} <small>{clock.format(r.receivedAt)}</small></time>}</td>
              <td role="cell"><strong>{r.booking.patientName}</strong><small>{r.serviceType.name}</small>
                <Link href={reportUrl(report.period, r.bookingId)} title={`Lihat penerimaan reservasi ${r.bookingId}`} aria-label={`Lihat penerimaan reservasi ${r.bookingId}`}>#{r.bookingId.slice(-9)} <span aria-hidden="true">↗</span></Link></td>
              <td role="cell"><span className={styles.sourceName}><span className={styles.sourceMark} data-source={r.source} aria-hidden="true" />{receiptSourceLabel(r.source)}</span>
                {r.source === "MANUAL" && <small>{cashierMethodLabel(r.cashierMethod)}</small>}</td>
              <td role="cell">{currency.format(r.amount)}</td>
            </tr>)}</tbody>
          </table>}
        {report.pageCount > 1 && <nav className={styles.pagination} aria-label="Halaman penerimaan">
          <span>Halaman {report.page} dari {report.pageCount}</span>
          {report.page > 1 && <Link href={reportUrl(report.period, booking, report.page - 1, report.refundPage)}>Sebelumnya</Link>}
          {report.page < report.pageCount && <Link href={reportUrl(report.period, booking, report.page + 1, report.refundPage)}>Berikutnya</Link>}
        </nav>}
      </section>
      <section id="pengembalian" className={styles.ledger} aria-labelledby="refund-heading">
        <div className={styles.ledgerHead}><div><h2 id="refund-heading">Rincian pengembalian</h2><p>{periodLabel} · {report.refundCount} pengembalian</p></div>
          {report.daily && report.refundCount > 0 && <a className={styles.exportLink} href={`/api/reports/receipts?${exportParams}&kind=refunds&refundMethod=1`} download>Unduh CSV pengembalian</a>}
        </div>
        {report.refundRows.length === 0 ? <p className={styles.emptyText}>Belum ada pengembalian pada periode ini.</p> :
          <table role="table" className={styles.receiptTable}>
            <caption className="sr-only">Pengembalian {periodLabel}, zona waktu {timezone}</caption>
            <thead role="rowgroup"><tr role="row"><th scope="col">Waktu pengembalian</th><th scope="col">Reservasi dan alasan</th><th scope="col">Penerimaan asal</th><th scope="col">Nominal dan cara pengembalian</th></tr></thead>
            <tbody role="rowgroup">{report.refundRows.map(r => <tr key={r.id} role="row">
              <td role="cell"><time dateTime={r.refundedAt.toISOString()}>{date.format(r.refundedAt)} <small>{clock.format(r.refundedAt)}</small></time></td>
              <td role="cell"><strong>{r.receipt.booking.patientName}</strong><small>{r.reason}</small><small>Dicatat oleh {r.recordedByName}</small>
                <Link href={reportUrl(report.period, r.receipt.bookingId)}>Lihat reservasi #{r.receipt.bookingId.slice(-9)}</Link></td>
              <td role="cell">{receiptSourceLabel(r.receipt.source)}<small>#{r.receipt.id.slice(-9)}</small></td>
              <td role="cell">{currency.format(r.amount)}<small>{refundMethodLabel(r.method)}</small></td>
            </tr>)}</tbody>
          </table>}
        {report.refundPageCount > 1 && <nav className={styles.pagination} aria-label="Halaman pengembalian">
          <span>Halaman {report.refundPage} dari {report.refundPageCount}</span>
          {report.refundPage > 1 && <Link href={reportUrl(report.period, booking, report.page, report.refundPage - 1) + "#pengembalian"}>Sebelumnya</Link>}
          {report.refundPage < report.refundPageCount && <Link href={reportUrl(report.period, booking, report.page, report.refundPage + 1) + "#pengembalian"}>Berikutnya</Link>}
        </nav>}
      </section>
      <p className={styles.footnote}>Penerimaan historis tanpa tanggal dihitung dalam saldo reservasi dan dikecualikan dari laporan periode.</p>
    </div>
  );
}
