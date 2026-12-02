"use client";

import { useState } from "react";
import type { DailyTrend } from "@/actions/analytics";
import styles from "./finance.module.css";

const number = new Intl.NumberFormat("id-ID");
const compact = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });
const rupiah = (amount: number) => `Rp${number.format(amount)}`;

export function FinanceTrend({ days }: { days: DailyTrend[] }) {
  const [metric, setMetric] = useState<"revenue" | "bookings">("revenue");
  const values = days.map(day => day[metric]);
  const peak = Math.max(0, ...values);
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, peak)));
  const ceiling = Math.ceil(Math.max(1, peak) / magnitude) * magnitude;
  const money = metric === "revenue";
  const display = money ? rupiah : (n: number) => number.format(n);
  const ticks = ceiling === 1 ? [1, 0] : [ceiling, Math.floor(ceiling / 2), 0];

  return (
    <section className={styles.panel}>
      <div className={styles.sectionHead}>
        <div><h2>Tren 30 hari</h2><p>{money ? "Menurut tanggal penerimaan" : "Menurut jadwal reservasi, kecuali yang dibatalkan"}</p></div>
        <div className={styles.switch} aria-label="Ukuran grafik" role="group">
          <button type="button" aria-pressed={money} onClick={() => setMetric("revenue")}>Penerimaan</button>
          <button type="button" aria-pressed={!money} onClick={() => setMetric("bookings")}>Reservasi</button>
        </div>
      </div>
      {peak === 0 ? <p className={styles.chartEmpty} role="status">{money ? "Belum ada penerimaan" : "Belum ada reservasi"} dalam 30 hari terakhir.</p> : <div className={styles.chart} aria-hidden="true">
        <div className={styles.plot}>
          {ticks.map(tick => <div key={tick} className={styles.gridLine} style={{ bottom: `${tick * 100 / ceiling}%` }}><span>{money ? "Rp" + compact.format(tick) : compact.format(tick)}</span></div>)}
          <div className={styles.bars}>
            {days.map(day => <div key={day.date} className={styles.barCell} title={`${day.label} · ${display(day[metric])}`}>
              <div className={styles.bar} style={{ transform: `scaleY(${day[metric] / ceiling})` }} />
            </div>)}
          </div>
        </div>
        <div className={styles.axis}>{[0, 7, 14, 21, 29].map(i => <span key={days[i].date}>{days[i].label}</span>)}</div>
      </div>}
      <details className={styles.chartData}>
        <summary>Lihat data harian</summary>
        <div className={styles.dataScroll}>
          <table><thead><tr><th>Tanggal</th><th>Reservasi</th><th>Penerimaan</th></tr></thead>
            <tbody>{days.map(day => <tr key={day.date}><td>{day.label}</td><td>{day.bookings}</td><td>{rupiah(day.revenue)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
