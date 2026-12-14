"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { addToWaitlist, bookFromWaitlist, removeFromWaitlist, waitlistTimes, type readWaitlist } from "@/actions/waitlist";
import { OperationsDialog } from "./operations-dialog";

type Queue = NonNullable<Awaited<ReturnType<typeof readWaitlist>>>;
type Entry = Queue["entries"][number];
type Choice = { kind: "add" } | { kind: "remove" | "book"; entry: Entry };
const labels = {
  available: "Tersedia", queued: "Menunggu giliran", waiting: "Masih penuh",
  inactive: "Jadwal tidak tersedia", expired: "Sudah lewat", unknown: "Gagal memuat jadwal",
};
const headings = { add: "Tambah pasien", book: "Buat reservasi", remove: "Keluarkan pasien?" };
const submitted = { add: "Pasien masuk daftar tunggu.", book: "Reservasi sudah dibuat.", remove: "Pasien keluar dari daftar tunggu." };

export function Waitlist({ data }: { data: Queue }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [notice, setNotice] = useState("");
  const { entries, page, pageCount, past, total } = data;
  const href = (number: number) => "/admin/waitlist?page=" + number + (past ? "&past=1" : "");
  function refresh(message = "") {
    setChoice(null);
    setNotice(message);
    startRefresh(() => router.refresh());
  }

  return <div className="nc-page ops-page waitlist">
    <header className="ops-header">
      <div>
        <h1 className="nc-title">Daftar tunggu</h1>
        <p>Hubungi pasien sesuai antrean. Buat reservasi setelah pasien setuju.</p>
      </div>
      <div className="waitlist-actions">
        <button className="ops-detail-trigger" disabled={refreshing} onClick={() => refresh()}>
          {refreshing ? "Memeriksa…" : "Perbarui"}
        </button>
        {!past && <button className="ops-primary" disabled={refreshing || !data.services.length}
          onClick={() => setChoice({ kind: "add" })}>Tambah pasien</button>}
      </div>
    </header>
    {notice && <p className="ops-notice" role="status">{notice}</p>}
    {!past && !data.services.length && <p className="ops-notice">Belum ada layanan tatap muka yang aktif.</p>}
    <section className="ops-sheet" aria-label="Antrean pasien" aria-busy={refreshing}>
      <div className="ops-sheet-head">
        <h2>{past ? "Jadwal lewat" : "Jadwal mendatang"} <span className="ops-count">({total})</span></h2>
        <Link className="ops-detail-trigger" href={past ? "/admin/waitlist" : "/admin/waitlist?past=1"}>
          {past ? "Lihat mendatang" : "Lihat yang lewat"}
        </Link>
      </div>
      {!entries.length ? <div className="ops-empty">
        <strong>{past ? "Tidak ada jadwal yang lewat." : "Belum ada pasien yang menunggu."}</strong>
        {!past && <p>Pasien bisa masuk daftar tunggu saat jam pilihannya penuh.</p>}
      </div> : <ol>
        {entries.map(entry => <li className="waitlist-row" key={entry.id}>
          <div className="waitlist-when"><strong>{entry.time}</strong><span>{entry.date}</span></div>
          <div><strong>{entry.patientName}</strong>
            <a href={"tel:" + entry.patientPhone}>{entry.patientPhone}</a>
            <small>Masuk {entry.joined}</small>
          </div>
          <div><strong>{entry.providerName}</strong><span>{entry.serviceName} · {entry.duration} menit</span></div>
          <div className="waitlist-status">
            <span className={"ops-pill " + (entry.state === "available" ? "good" : entry.state === "unknown" ? "warn" : "")}>
              {labels[entry.state]}
            </span>
            {entry.state === "available" && <button className="ops-primary" disabled={refreshing}
              onClick={() => setChoice({ kind: "book", entry })}>Buat reservasi</button>}
          </div>
          <button className="waitlist-remove" aria-label={"Keluarkan " + entry.patientName} disabled={refreshing}
            onClick={() => setChoice({ kind: "remove", entry })}>Keluarkan</button>
        </li>)}
      </ol>}
      {pageCount > 1 && <nav className="ops-booking-pages" aria-label="Halaman daftar tunggu">
        <span>Halaman {page} dari {pageCount}</span>
        {page > 1 && <Link rel="prev" href={href(page - 1)}>Sebelumnya</Link>}
        {page < pageCount && <Link rel="next" href={href(page + 1)}>Berikutnya</Link>}
      </nav>}
    </section>
    {choice && <WaitlistDialog choice={choice} data={data} onCancel={() => setChoice(null)}
      onSaved={() => refresh(submitted[choice.kind])} />}
  </div>;
}

function WaitlistDialog({ data, choice, onCancel, onSaved }: {
  data: Queue; choice: Choice; onCancel: () => void; onSaved: () => void;
}) {
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [date, setDate] = useState(data.today);
  const [time, setTime] = useState("");
  const [slots, setSlots] = useState<Awaited<ReturnType<typeof waitlistTimes>> | null>(null);
  const entry = choice.kind === "add" ? null : choice.entry;
  useEffect(() => {
    if (!serviceId || !date) return;
    let active = true;
    waitlistTimes(serviceId, date).then(result => {
      if (active) setSlots(result);
    }).catch(() => {
      if (active) setSlots({ success: false, error: "Gagal memuat jam. Pilih tanggal kembali." });
    });
    return () => { active = false; };
  }, [serviceId, date]);

  function clearTimes() {
    setTime("");
    setSlots(null);
    setError("");
  }
  const times = slots?.success ? slots.times : [];
  const loading = serviceId && date && !slots;
  const title = headings[choice.kind];
  return <OperationsDialog label={title} onClose={onCancel}>
    <div className="ops-visit ops-transfer">
      <header><h2>{title}</h2></header>
      <section>
        <form onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setError("");
          startSaving(async () => {
            try {
              const result = choice.kind === "add"
                ? await addToWaitlist({ serviceTypeId: serviceId, date, startTime: time,
                  patientName: String(form.get("name")), patientPhone: String(form.get("phone")) })
                : choice.kind === "remove" ? await removeFromWaitlist(choice.entry.id)
                : await bookFromWaitlist({ entryId: choice.entry.id, expectedPrice: choice.entry.price,
                  expectedServiceName: choice.entry.serviceName, expectedProviderName: choice.entry.providerName,
                  expectedDuration: choice.entry.duration, expectedProviderId: choice.entry.providerId, patientAgreed: agreed });
              if (result.success) onSaved();
              else { setAgreed(false); setError(result.error); }
            } catch {
              setError("Koneksi terputus. Perbarui daftar sebelum mencoba lagi.");
            }
          });
        }}>
          {choice.kind === "add" && <>
            <p>Pilih jam yang penuh untuk layanan tatap muka. Pasien belum mendapat reservasi.</p>
            <label className="ops-transfer-field">Nama pasien
              <input type="text" name="name" autoComplete="off" required minLength={2} maxLength={100} disabled={saving} />
            </label>
            <label className="ops-transfer-field">Nomor telepon
              <input type="tel" name="phone" autoComplete="off" required maxLength={32} disabled={saving} />
            </label>
            <label className="ops-transfer-field">Praktisi dan layanan
              <select value={serviceId} required disabled={saving} onChange={event => {
                setServiceId(event.target.value); clearTimes();
              }}>
                <option value="">Pilih layanan</option>
                {data.services.map(service => <option key={service.id} value={service.id}>{service.user.name} · {service.name}</option>)}
              </select>
            </label>
            <div className="ops-transfer-schedule">
              <label className="ops-transfer-field">Tanggal
                <input type="date" min={data.today} required value={date} disabled={saving}
                  onChange={event => { setDate(event.target.value); clearTimes(); }} />
              </label>
              <label className="ops-transfer-field">Jam yang penuh
                <select required value={time} disabled={saving || !times.length} onChange={event => setTime(event.target.value)}>
                  <option value="">{loading ? "Memuat…" : "Pilih jam"}</option>
                  {times.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </div>
            {slots && !times.length && <p role="status">{slots.success ? "Tidak ada jam penuh pada tanggal ini." : slots.error}</p>}
          </>}
          {entry && <div className="waitlist-choice">
            <strong>{entry.patientName}</strong><p>{entry.patientPhone}</p>
            <p>{entry.date} · {entry.time}</p>
            <p>{entry.providerName} · {entry.serviceName} · {entry.duration} menit</p>
          </div>}
          {entry && choice.kind === "book" && <>
            <strong className="ops-transfer-payment">{entry.price > 0 ? "Bayar di kasir Rp" + entry.price.toLocaleString("id-ID") : "Gratis"}</strong>
            <label className="ops-transfer-consent">
              <input type="checkbox" checked={agreed} required disabled={saving} onChange={event => setAgreed(event.target.checked)} />
              Pasien menyetujui jadwal dan biaya ini.
            </label>
          </>}
          {choice.kind === "remove" && <p>Pasien akan kehilangan urutan antrean. Reservasi lain tetap berlaku.</p>}
          {error && <p role="alert" className="ops-notice danger">{error}</p>}
          <div className="waitlist-actions">
            <button type="button" className="ops-detail-trigger" onClick={onCancel} disabled={saving}>Batal</button>
            <button type="submit" className="ops-primary" disabled={saving || (choice.kind === "add" && !time) || (choice.kind === "book" && !agreed)}>
              {saving ? "Menyimpan…" : choice.kind === "add" ? "Masukkan ke daftar" : choice.kind === "book" ? "Simpan reservasi" : "Keluarkan dari daftar"}
            </button>
          </div>
        </form>
      </section>
    </div>
  </OperationsDialog>;
}
