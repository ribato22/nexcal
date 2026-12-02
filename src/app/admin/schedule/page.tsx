import { redirectReceptionist } from "@/lib/rbac";
import "@/components/admin/operations.css";
import { getSchedules } from "@/actions/schedule";
import { getDateOverrides } from "@/actions/date-override";
import { ScheduleEditor } from "@/components/admin/schedule-editor";
import { DateOverrideManager } from "@/components/admin/date-override-manager";

export default async function SchedulePage() {
  await redirectReceptionist();
  const [schedules, overrides] = await Promise.all([
    getSchedules(),
    getDateOverrides(),
  ]);

  const initialSessions = schedules.map((s) => ({
    dayOfWeek: s.dayOfWeek,
    startTime: s.startTime,
    endTime: s.endTime,
  }));

  return (
    <div className="nc-page ops-page">
      <header className="ops-header"><div><h1 className="nc-title">Jadwal operasional</h1>
        <p>Atur jam layanan rutin dan pengecualian untuk tanggal tertentu.</p></div></header>
      <div className="ops-schedule">
        <section className="ops-sheet ops-padded">
          <div className="ops-section-title"><h2>Jam kerja mingguan</h2>
            <p>Tambahkan sesi terpisah untuk jadwal pagi dan sore.</p></div>
          <ScheduleEditor initialSessions={initialSessions} />
        </section>
        <section className="ops-sheet ops-padded">
          <div className="ops-section-title"><h2>Pengecualian tanggal</h2>
            <p>Tetapkan hari libur atau jam khusus yang menggantikan jadwal mingguan.</p></div>
          <DateOverrideManager overrides={overrides} />
        </section>
      </div>
    </div>
  );
}
