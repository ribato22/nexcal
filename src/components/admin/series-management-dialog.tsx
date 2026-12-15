"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { addDays, format, parseISO } from "date-fns";
import { id } from "date-fns/locale";
import { getSeriesVisitDetail, type BookingWithService } from "@/actions/admin-bookings";
import { getSeriesPlan, previewSeriesChanges, saveSeriesChanges } from "@/actions/series-management";
import { formatRupiah } from "@/components/booking/payment-details";
import { formatBookingTime } from "@/lib/booking-date";
import type { SeriesPlan, SeriesProposal, SeriesVisit } from "@/lib/series-management";
import { OperationsDialog } from "./operations-dialog";
import "./series-management.css";

type Scope = "SINGLE" | "MOVE" | "CANCEL";
type Step = "options" | "schedule" | "review" | "result";
type Choices = Record<string, string | null>;
type Result = Extract<Awaited<ReturnType<typeof saveSeriesChanges>>, { success: true }>;

const steps = ["options", "schedule", "review", "result"] as const;
const labels = ["Pilihan", "Jadwal", "Tinjau", "Hasil"];
const titles = { options: "Kelola seri", schedule: "Periksa jadwal", review: "Tinjau bersama pasien", result: "Hasil perubahan" };
const day = (date: string) => format(parseISO(date), "EEE, d MMM yyyy", { locale: id });
const shift = (date: string, days: number) => format(addDays(parseISO(date), days), "yyyy-MM-dd");
const clock = (value: string) => value.replace(":", ".");
const failed = "Jadwal belum dapat dimuat. Periksa koneksi lalu coba lagi.";

function decision(row: SeriesProposal, choices: Choices) {
  if (row.status !== "BUSY") return row.status;
  const selected = choices[row.id];
  if (selected === null) return "KEEP";
  if (selected && row.availableTimes.includes(selected)) return "MOVE";
  return "BUSY";
}

// Keep an answer only if it still addresses the same conflict after a fresh preview.
function validChoices(before: SeriesProposal[], after: SeriesProposal[], choices: Choices) {
  const retained: Choices = {};
  for (const row of after) {
    const previous = before.find(item => item.id === row.id);
    const choice = choices[row.id];
    if (previous?.status !== "BUSY" || row.status !== "BUSY" || previous.date !== row.date ||
      previous.time !== row.time || previous.providerName !== row.providerName || previous.price !== row.price ||
      previous.serviceName !== row.serviceName || previous.targetDate !== row.targetDate ||
      previous.targetTime !== row.targetTime) continue;
    if (choice === null || (choice && row.availableTimes.includes(choice))) retained[row.id] = choice;
  }
  return retained;
}

function difference(before: SeriesVisit[], after: SeriesVisit[]) {
  const notes: string[] = [];
  for (const visit of before) {
    const next = after.find(item => item.id === visit.id);
    if (!next) notes.push(`${day(visit.date)} tidak lagi terjadwal dalam seri ini.`);
    else if (visit.date !== next.date || visit.time !== next.time) {
      notes.push(`${day(visit.date)} · ${clock(visit.time)} kini ${day(next.date)} · ${clock(next.time)}.`);
    } else if (visit.price !== next.price) notes.push(`${day(next.date)} kini ${formatRupiah(next.price)}.`);
    else if (visit.excluded !== next.excluded) notes.push(`${day(next.date)} · ${next.excluded ?? "Bisa diubah kembali."}`);
  }
  for (const visit of after) {
    if (!before.some(item => item.id === visit.id)) notes.push(`${day(visit.date)} · Kunjungan baru.`);
  }
  return notes;
}

export function SeriesManagementDialog({ booking, sourceId, timeZone, onClose, onSaved, renderDetail }: {
  booking: BookingWithService;
  sourceId: string;
  timeZone: string;
  onClose: () => void;
  onSaved: (message: string) => void;
  renderDetail: (visit: BookingWithService, close: () => void, saved: (() => void) | undefined,
    changed: (id: string | null) => void) => ReactNode;
}) {
  const [plan, setPlan] = useState<SeriesPlan | null>(null);
  const [bookingId, setBookingId] = useState(booking.id);
  const [scope, setScope] = useState<Scope>("SINGLE");
  const [step, setStep] = useState<Step>("options");
  const [firstDate, setFirstDate] = useState("");
  const [time, setTime] = useState("");
  const [reason, setReason] = useState("");
  const [rows, setRows] = useState<SeriesProposal[]>([]);
  const [choices, setChoices] = useState<Choices>({});
  const [agreed, setAgreed] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [detail, setDetail] = useState<BookingWithService | null>(null);
  const [error, setError] = useState("");
  const [changes, setChanges] = useState<string[]>([]);
  const [stale, setStale] = useState(false);
  const [busy, start] = useTransition();
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    getSeriesPlan({ bookingId: booking.id, sourceId }).then(data => {
      if (!live) return;
      if (!data.success) return setError(data.error);
      const visit = data.plan.visits.find(item => item.id === booking.id);
      if (!visit) return setError("Kunjungan tidak lagi tersedia. Periksa kembali daftar reservasi.");
      setPlan(data.plan);
      setFirstDate(visit.date);
      setTime(visit.time);
    }).catch(() => { if (live) setError(failed); });
    return () => { live = false; };
  }, [booking.id, sourceId]);

  useEffect(() => {
    const target = error ? alert.current : heading.current;
    target?.focus({ preventScroll: true });
    target?.closest(".series-scroll")?.scrollTo(0, 0);
  }, [step, plan, error]);

  const cancel = scope === "CANCEL";
  const visits = plan?.visits ?? [];
  const index = visits.findIndex(visit => visit.id === bookingId);
  const selected = visits[index];
  const service = scope === "SINGLE" ? selected : plan;
  const following = visits.slice(index);
  const eligible = following.filter(visit => !visit.excluded).length;
  const excluded = following.length - eligible;
  const changed = rows.filter(row => ["MOVE", "CANCEL"].includes(decision(row, choices)));
  const unresolved = rows.filter(row => decision(row, choices) === "BUSY").length;
  const unchanged = visits.length - changed.length;
  const action = cancel ? "CANCEL" : "MOVE";
  const request = { bookingId, sourceId, version: plan?.version, action, ...(!cancel && { firstDate, time }) };
  const summary = (done: boolean) => `${changed.length} kunjungan ${done ? "" : "akan "}${cancel ? "dibatalkan" : "dipindah"} · ${unchanged} tetap`;
  const title = cancel && step === "schedule" ? "Periksa pembatalan" : titles[step];

  function reload() {
    start(async () => {
      try {
        const data = await getSeriesPlan({ bookingId, sourceId });
        if (!data.success) return setError(data.error);
        const visit = data.plan.visits.find(item => item.id === bookingId);
        if (!visit) return setError("Kunjungan tidak lagi tersedia. Periksa kembali daftar reservasi.");
        setChanges(difference(visits, data.plan.visits));
        if (!selected || visit.date !== selected.date) {
          setFirstDate(visit.date);
          setChoices({});
        }
        if (!time) setTime(visit.time);
        setPlan(data.plan);
        setAgreed(false);
        setStale(false);
        setError("");
        setStep("options");
      } catch { setError(failed); }
    });
  }

  function openVisit(id: string) {
    start(async () => {
      try {
        const visit = await getSeriesVisitDetail(sourceId, id);
        setDetail(visit);
        setError(visit ? "" : "Kunjungan tidak tersedia. Periksa daftar reservasi.");
      } catch { setError("Detail belum dapat dimuat. Periksa koneksi lalu coba lagi."); }
    });
  }

  function check() {
    if (scope === "SINGLE") return openVisit(bookingId);
    setAgreed(false);
    start(async () => {
      try {
        const data = await previewSeriesChanges(request);
        if (!data.success) {
          setStale(data.stale);
          return setError(data.error);
        }
        setChoices(validChoices(rows, data.rows, choices));
        setRows(data.rows);
        setStep("schedule");
        setError("");
      } catch { setError(failed); }
    });
  }

  function save() {
    if (!agreed || !changed.length || unresolved || stale || busy) return;
    start(async () => {
      try {
        const data = await saveSeriesChanges({
          ...request, patientAgreed: true, reason: cancel ? reason.trim() : undefined,
          choices: cancel ? [] : rows.filter(row => row.status !== "EXCLUDED").map(row => ({
            id: row.id, time: decision(row, choices) === "KEEP" ? null : row.status === "BUSY" ? choices[row.id] : row.targetTime,
          })),
        });
        if (!data.success) {
          setAgreed(false);
          setStale(true);
          setError(data.error);
          setStep("schedule");
          return;
        }
        setError("");
        setRows(data.rows);
        setResult(data);
        setStep("result");
        onSaved(summary(true) + ".");
      } catch {
        setAgreed(false);
        setStale(true);
        setError("Hasil penyimpanan belum diterima. Periksa daftar reservasi sebelum mencoba lagi.");
        setStep("schedule");
      }
    });
  }

  function selectStart(id: string) {
    const visit = visits.find(item => item.id === id);
    if (!visit) return;
    setBookingId(visit.id);
    setTime(visit.time);
    setFirstDate(visit.date);
    setChoices({});
    setError("");
  }

  const canCheck = scope === "SINGLE" || (eligible > 0 && (cancel || Boolean(firstDate && time)));
  const canReview = !unresolved && changed.length > 0 && (!cancel || reason.trim() !== "");
  const singleLabel = selected?.canReschedule ? "Jadwalkan ulang" : "Buka detail";
  const submit = step === "options" ? scope === "SINGLE" ? singleLabel : cancel ? "Periksa pembatalan" : "Periksa jadwal"
    : step === "schedule" ? "Tinjau pilihan" : step === "review"
      ? cancel ? `Batalkan ${changed.length} kunjungan` : `Simpan ${changed.length} perubahan`
      : "Kembali ke reservasi";

  return <OperationsDialog label="Kelola seri" onClose={onClose}>
    <form className="series-editor ops-visit ops-transfer" onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      if (step === "result") onClose();
      else if (!plan || stale) reload();
      else if (step === "options" && canCheck) check();
      else if (step === "schedule" && canReview) { setAgreed(false); setStep("review"); }
      else if (step === "review") save();
    }}>
      <div className="series-scroll">
        <header>
          <div>
            <h2 ref={heading} tabIndex={-1}>{title}</h2>
            <p><strong>{plan?.patientName ?? booking.patientName}</strong> · {service?.providerName ?? booking.user.name} · {service?.serviceName ?? booking.serviceType.name}</p>
            <p>Waktu klinik ({timeZone})</p>
          </div>
          <button type="button" className="ops-detail-close" aria-label="Tutup kelola seri" disabled={busy} onClick={onClose}>
            <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m5 5 10 10M15 5 5 15" /></svg>
          </button>
        </header>
        <ol className="series-progress" aria-label="Langkah pengelolaan seri">
          {steps.map((part, i) => <li key={part} aria-current={part === step ? "step" : undefined}
            data-done={i < steps.indexOf(step)}>{i + 1} {labels[i]}</li>)}
        </ol>
        {error && <div role="alert" tabIndex={-1} ref={alert} className="ops-notice danger">{error}</div>}
        {!plan && !error && <p role="status">Memuat kunjungan…</p>}
        {plan && selected && <fieldset className="series-body" key={step} disabled={busy || stale}>
          {step === "options" ? <>
            {!!changes.length && <div className="ops-notice" role="status">
              <strong>Jadwal terbaru</strong>
              {changes.map((note, i) => <p key={i}>{note}</p>)}
            </div>}
            <label className="ops-transfer-field">Mulai dari kunjungan
              <select value={bookingId} onChange={event => selectStart(event.target.value)}>
                {visits.map(visit => <option key={visit.id} value={visit.id}>{day(visit.date)} · {clock(visit.time)}</option>)}
              </select>
            </label>
            {selected.originalDate !== selected.date && <p>Tanggal asal · {day(selected.originalDate)}</p>}
            <fieldset className="series-options">
              <legend>Apa yang diminta pasien?</legend>
              {([
                ["SINGLE", "Hanya kunjungan ini", selected.canReschedule ? "Buka jadwal satu reservasi." : "Periksa detail sebelum mengalihkan kunjungan."],
                ["MOVE", "Kunjungan ini dan berikutnya", `Atur ulang ${eligible} kunjungan.`],
                ["CANCEL", "Batalkan sisa kunjungan", `Batalkan ${eligible} kunjungan mulai ${day(selected.date)}.`],
              ] as const).map(([value, text, hint]) => <label key={value}>
                <input type="radio" name="scope" checked={scope === value} value={value}
                  onChange={() => { setScope(value); setError(""); }} />
                <span><strong>{text}</strong><small>{hint}</small></span>
              </label>)}
            </fieldset>
            {scope !== "SINGLE" && excluded > 0 && <div className="series-exceptions">
              <strong>Perlu ditinjau sendiri · {excluded}</strong>
              {following.filter(row => row.excluded).map(row => <p key={row.id}>
                {day(row.date)} · {row.providerName} · {row.serviceName} · Tetap {clock(row.time)}. {row.excluded}
              </p>)}
            </div>}
            {scope === "MOVE" && eligible > 0 && <>
              <div className="ops-transfer-schedule">
                <label className="ops-transfer-field">{selected.excluded ? "Tanggal acuan baru" : "Tanggal baru pertama"}
                  <input type="date" value={firstDate} required min={shift(selected.date, -6)} max={shift(selected.date, 6)}
                    onChange={event => { setFirstDate(event.target.value); setError(""); }} />
                </label>
                <label className="ops-transfer-field">Jam baru
                  <input type="time" value={time} required onChange={event => { setTime(event.target.value); setError(""); }} />
                </label>
              </div>
              <p>{selected.excluded && "Kunjungan pilihan tetap. Tanggalnya hanya menjadi acuan pergeseran. "}
                Geser hingga 6 hari. Minggu yang dilewati tetap kosong.</p>
            </>}
          </> : <>
            {step === "schedule" ? <p className="series-context">{cancel
              ? "Periksa tanggal yang akan dibatalkan." : "Jam baru belum ditahan. Periksa usulan untuk setiap kunjungan."}</p>
              : <div role="status" className="series-context">
                <strong>{summary(!!result)}</strong>
                {result && <p>{result.actorName} · {dayInClinic(result.changedAt, timeZone)} · {formatBookingTime(result.changedAt, timeZone)}</p>}
              </div>}
            <div>
              {rows.map(row => <Visit key={row.id} row={row} step={step} choices={choices} openVisit={openVisit}
                choose={value => setChoices(current => ({ ...current, [row.id]: value }))} />)}
            </div>
            {index > 0 && <div>
              <strong>Tetap sesuai jadwal · {index}</strong>
              {visits.slice(0, index).map(visit => <p key={visit.id}>{day(visit.date)} · {clock(visit.time)}</p>)}
            </div>}
            {step === "schedule" && !stale && <p role="status">{unresolved
              ? `${unresolved} jadwal penuh. Pertahankan jam lama atau pilih jam yang tersedia.` : !changed.length
                ? "Jadwal tetap. Kembali untuk memilih tanggal atau jam lain." : summary(false)}</p>}
            {cancel && (step === "schedule"
              ? <label className="ops-transfer-field">Alasan pembatalan
                <textarea rows={2} maxLength={500} required value={reason} onChange={event => setReason(event.target.value)} />
              </label> : <p>Alasan pembatalan · {reason}</p>)}
            <p>Biaya per kunjungan. Tidak ada pembayaran atau pengembalian otomatis.</p>
            {step === "review" && <label className="series-confirm">
              <input type="checkbox" required checked={agreed} onChange={event => setAgreed(event.target.checked)} />
              Pasien menyetujui {cancel ? "pembatalan" : "jadwal dan biaya"} untuk {changed.length} kunjungan di atas.
            </label>}
          </>}
          <aside>
            <strong>Kunjungan awal tetap{plan.source.settled && " lunas"} · {day(plan.source.date)}</strong>
            <p>{formatRupiah(plan.source.paid)} diterima · {plan.source.receiptCount} kuitansi</p>
          </aside>
        </fieldset>}
      </div>
      {(plan || error) && <footer>
        {step !== "result" && <button type="button" disabled={busy} className="ops-detail-trigger" onClick={() => {
          if (step === "options" || stale) return onClose();
          setAgreed(false);
          setError("");
          setStep(step === "review" ? "schedule" : "options");
        }}>Kembali</button>}
        <button type="submit" className="ops-primary" data-cancel={cancel && step === "review"}
          disabled={busy || (!stale && !!plan && (step === "options" ? !canCheck : step === "schedule" ? !canReview : step === "review" && !agreed))}>
          {busy ? step === "review" ? "Menyimpan…" : "Memuat…" : stale || !plan ? "Periksa lagi" : submit}
        </button>
      </footer>}
    </form>
    {detail && renderDetail(detail, () => setDetail(null), step === "options" && selected?.canReschedule ? () => {
      onSaved(`Jadwal kunjungan ${detail.patientName} telah diperbarui.`);
      onClose();
    } : undefined, id => { if (id) openVisit(id); })}
  </OperationsDialog>;
}

function dayInClinic(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone }).format(new Date(value));
}

function Visit({ row, step, choices, choose, openVisit }: {
  row: SeriesProposal; step: Step; choices: Choices;
  choose: (time: string | null) => void; openVisit: (id: string) => void;
}) {
  const status = decision(row, choices);
  const done = step === "result";
  const date = done ? row.targetDate : row.date;
  const target = row.status === "BUSY" ? choices[row.id] : row.targetTime;
  const alternative = choices[row.id] != null;
  const alternatives = row.availableTimes.filter(time => row.targetDate !== row.date || time !== row.time);
  return <div className="series-row">
    <div>
      <strong>{day(date)}</strong>
      {(!done || status === "CANCEL") && <small>{done ? "Jadwal terakhir" : "Sekarang"} · {clock(row.time)}</small>}
      {row.originalDate !== date && <small>Asal · {day(row.originalDate)}</small>}
    </div>
    <div className="series-proposal">
      {row.status === "BUSY" && step === "schedule" ? <fieldset>
        <legend>{row.targetDate !== row.date && `${day(row.targetDate)} · `}{clock(row.targetTime ?? "")} penuh</legend>
        <label><input type="radio" name={row.id} checked={choices[row.id] === null} onChange={() => choose(null)} />
          Pertahankan {clock(row.time)}
        </label>
        {alternatives.length > 0 && <>
          <label><input type="radio" name={row.id} checked={alternative} onChange={() => choose("")} />
            Pilih jam lain
          </label>
          {alternative && <select aria-label={`Jam alternatif ${day(row.targetDate)}`} required value={choices[row.id] ?? ""}
            onChange={event => choose(event.target.value)}>
            <option value="">Pilih jam</option>
            {alternatives.map(time => <option key={time} value={time}>{clock(time)}</option>)}
          </select>}
        </>}
      </fieldset> : status === "EXCLUDED" ? <>
        <strong>Perlu ditinjau</strong>
        <small>{row.excluded}</small>
        <small>{row.providerName} · {row.serviceName} · Tetap {clock(row.time)}</small>
      </> : status === "CANCEL" ? <strong className="series-danger">{done ? "Dibatalkan" : "Akan dibatalkan"}</strong>
        : status === "KEEP" ? <strong>Tetap {clock(row.time)}</strong>
          : <><small>{done ? "Jadwal baru" : "Usulan"}</small>
            <strong>{row.targetDate !== date && `${day(row.targetDate)} · `}{clock(target ?? "")}</strong></>}
      {done && <div><button type="button" className="ops-detail-trigger" aria-haspopup="dialog"
        aria-label={`Buka detail ${day(date)}`} onClick={() => openVisit(row.id)}>Buka detail</button></div>}
    </div>
    <div className="series-price"><small>Biaya</small>{row.price ? formatRupiah(row.price) : "Gratis"}</div>
  </div>;
}
