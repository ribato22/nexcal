"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { addMonths, eachDayOfInterval, endOfMonth, format, getDay, isBefore, isSameDay, parseISO, startOfMonth, subMonths } from "date-fns";
import { id as localeId } from "date-fns/locale";
import { createBookingAction, type BookingResult } from "@/actions/booking";
import { getActiveServices, getAvailableSlotsAction, getNearestSlotsAction } from "@/actions/slots";
import { formatRupiah } from "./payment-details";
import { DetailLine, PatientHeader } from "./patient-header";

interface Provider { id: string; name: string; clinicName: string | null }
type Service = Awaited<ReturnType<typeof getActiveServices>>[number];
type TimeSlot = Awaited<ReturnType<typeof getAvailableSlotsAction>>["slots"][number];
type Stage = "Layanan" | "Jadwal" | "Data diri";
const stages: Stage[] = ["Layanan", "Jadwal", "Data diri"];
const fullDate = (day: Date) => format(day, "EEEE, d MMMM yyyy", { locale: localeId });
type SuggestedTime = Awaited<ReturnType<typeof getNearestSlotsAction>>["suggestions"][number];

function NearestSlots({ serviceId, zone, selected, onSelect }: {
  serviceId: string; zone: string; selected: string | null; onSelect: (slot: SuggestedTime) => void;
}) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof getNearestSlotsAction>> | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    getNearestSlotsAction(serviceId).then(value => {
      if (active) setResult(value);
    }).catch(() => {
      if (active) setResult({ suggestions: [], error: "Jadwal terdekat belum dapat dimuat." });
    });
    return () => { active = false; };
  }, [serviceId, retry]);
  return <section className="pt-nearest" aria-label="Jadwal terdekat">
    <h3>Jadwal terdekat <small className="pt-help">({zone})</small></h3>
    {!result ? <p role="status" className="pt-help">Memeriksa ketersediaan…</p>
      : result.error ? <p className="pt-note" role="alert">{result.error} <button type="button" onClick={() => { setResult(null); setRetry(value => value + 1); }}>Coba lagi</button></p>
      : result.suggestions.length ? <div className="pt-nearest-options">{result.suggestions.map(slot => {
        const key = slot.date + "T" + slot.startTime;
        return <button key={key} type="button" aria-pressed={key === selected} onClick={() => onSelect(slot)}>
          <strong>{slot.startTime}</strong><span>{format(parseISO(slot.date), "EEE, d MMM", { locale: localeId })}</span>
        </button>;
      })}</div> : <p className="pt-help">Belum ada jadwal dalam 30 hari ke depan. Pilih tanggal lain di kalender.</p>}
  </section>;
}

function Arrow({ back = false }: { back?: boolean }) {
  return <svg className={back ? "pt-arrow pt-back" : "pt-arrow"} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function CalendarPicker({ selected, todayLabel, onSelect }: { selected: Date | null; todayLabel: string; onSelect: (day: Date) => void }) {
  const today = parseISO(todayLabel);
  const [month, setMonth] = useState(() => startOfMonth(selected || today));
  const days = eachDayOfInterval({ start: month, end: endOfMonth(month) });
  return (
    <section aria-label="Tanggal reservasi" className="pt-calendar">
      <div className="pt-calendar-top">
        <h3 aria-live="polite">{format(month, "MMMM yyyy", { locale: localeId })}</h3>
        <div>
          <button type="button" aria-label="Bulan sebelumnya" disabled={!isBefore(startOfMonth(today), month)} onClick={() => setMonth(subMonths(month, 1))}><Arrow back /></button>
          <button type="button" aria-label="Bulan berikutnya" onClick={() => setMonth(addMonths(month, 1))}><Arrow /></button>
        </div>
      </div>
      <div className="pt-dates">
        {["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"].map(name => <span className="pt-weekday" key={name}>{name}</span>)}
        {Array.from({ length: getDay(month) }, (_, index) => <span key={index} />)}
        {days.map(day => (
          <button key={day.toISOString()} type="button" disabled={isBefore(day, today)}
            aria-current={isSameDay(day, today) ? "date" : undefined} aria-label={fullDate(day)}
            aria-pressed={!!selected && isSameDay(day, selected)} onClick={() => onSelect(day)}>
            {format(day, "d")}
          </button>
        ))}
      </div>
    </section>
  );
}

function BookingSuccess({ summary, schedulingZone }: { summary: NonNullable<BookingResult["summary"]>; schedulingZone: string }) {
  const total = summary.totalPrice ?? 0;
  const due = summary.paymentAmount ?? 0;
  const deposit = due > 0 && due < total;
  return (
    <main className="pt-frame pt-complete">
      <h1 className="pt-title">Reservasi tercatat.</h1>
      <p className="pt-intro">Terima kasih, {summary.patientName}. {due > 0 ? "Reservasi Anda menunggu pembayaran." : "Anda akan mendapat konfirmasi dari pengelola."}</p>
      <section className="pt-sheet" aria-label="Ringkasan reservasi">
        <h2>{summary.serviceName}</h2>
        <dl className="pt-details">
          <DetailLine label="Tanggal">{fullDate(parseISO(summary.date))}</DetailLine>
          <DetailLine label="Waktu">{summary.time} {schedulingZone}</DetailLine>
          {total > 0 && <DetailLine label="Total layanan">{formatRupiah(total)}</DetailLine>}
          {total > 0 && due === 0 && <DetailLine label="Bayar di kasir">{formatRupiah(total)}</DetailLine>}
          {deposit && <><DetailLine label="DP yang ditagihkan">{formatRupiah(due)}</DetailLine><DetailLine label="Sisa setelah DP dibayar">{formatRupiah(total - due)}</DetailLine></>}
          {summary.paymentDueAt && <DetailLine label="Batas pembayaran">{new Intl.DateTimeFormat("id-ID", {
            timeZone: schedulingZone, dateStyle: "long", timeStyle: "short",
          }).format(new Date(summary.paymentDueAt))} {schedulingZone}</DetailLine>}
        </dl>
        {due > 0 && (summary.paymentUrl
          ? <a href={summary.paymentUrl} className="pt-primary">{deposit ? "Bayar DP" : "Bayar sekarang"} {formatRupiah(due)} <Arrow /></a>
          : <p className="pt-note">Hubungi pengelola untuk membayar langsung.</p>)}
        {summary.manageUrl && <div className="pt-manage-link"><a href={summary.manageUrl} className="pt-secondary">Kelola Reservasi Anda <Arrow /></a><p className="pt-help">Simpan tautan ini untuk melihat status, mengubah jadwal, atau membatalkan reservasi.</p></div>}
      </section>
      <button type="button" className="pt-text-button" onClick={() => window.location.reload()}>Buat reservasi lain <Arrow /></button>
    </main>
  );
}

export function BookingWizard({ providers, schedulingZone, todayLabel }: { providers: Provider[]; schedulingZone: string; todayLabel: string }) {
  const [providerId, setProviderId] = useState<string | null>(providers.length === 1 ? providers[0].id : null);
  const [services, setServices] = useState<Service[]>([]);
  const [servicesLoading, setServicesLoading] = useState(providers.length === 1);
  const [serviceError, setServiceError] = useState(false);
  const [serviceRetry, setServiceRetry] = useState(0);
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [date, setDate] = useState<Date | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [slots, setSlots] = useState<TimeSlot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotError, setSlotError] = useState<string | null>(null);
  const [slotRetry, setSlotRetry] = useState(0);
  const [stage, setStage] = useState<Stage>("Layanan");
  const [details, setDetails] = useState({ name: "", phone: "", notes: "" });
  const [result, formAction, pending] = useActionState(createBookingAction, { success: false, error: null, bookingId: null, summary: null });
  const choiceHeading = useRef<HTMLHeadingElement>(null);
  const stageIndex = stages.indexOf(stage);
  const provider = providers.find(item => item.id === providerId);
  const service = services.find(item => item.id === serviceId);
  const clinic = providers[0]?.clinicName && providers.every(item => item.clinicName === providers[0].clinicName) ? providers[0].clinicName : null;
  const StageHeading = stage === "Layanan" ? "h2" : "h1";
  const headings = {
    Layanan: providers.length > 1 ? "Pilih praktisi" : "Pilih layanan",
    Jadwal: "Pilih jadwal",
    "Data diri": "Data diri Anda",
  };

  useEffect(() => {
    if (!providerId) return;
    let active = true;
    getActiveServices(providerId).then(items => {
      if (active) { setServices(items); setServicesLoading(false); }
    }).catch(() => {
      if (active) { setServiceError(true); setServicesLoading(false); }
    });
    return () => { active = false; };
  }, [providerId, serviceRetry]);

  useEffect(() => {
    if (!serviceId || !date) return;
    let active = true;
    getAvailableSlotsAction(format(date, "yyyy-MM-dd"), serviceId).then(data => {
      if (active) {
        setSlots(data.slots); setSlotError(data.error); setSlotsLoading(false);
        setTime(previous => data.slots.some(slot => slot.available && slot.startTime === previous) ? previous : null);
      }
    }).catch(() => {
      if (active) { setSlotError("Jadwal belum dapat dimuat. Silakan coba lagi."); setSlotsLoading(false); setTime(null); }
    });
    return () => { active = false; };
  }, [serviceId, date, slotRetry]);

  function chooseProvider(id: string) {
    if (id === providerId) return;
    setProviderId(id); setServiceId(null); setDate(null); setTime(null); setServices([]); setSlots([]);
    setServicesLoading(true); setServiceError(false);
  }
  function chooseDate(day: Date) {
    if (date && isSameDay(day, date)) return;
    setSlots([]); setTime(null); setSlotError(null); setSlotsLoading(true); setDate(day);
  }
  function chooseSuggested(slot: SuggestedTime) {
    const day = parseISO(slot.date);
    if (date && isSameDay(day, date)) {
      setSlotRetry(value => value + 1);
      setSlotsLoading(true);
    } else {
      chooseDate(day);
    }
    setTime(slot.startTime);
  }
  function moveTo(next: Stage) {
    setStage(next);
    requestAnimationFrame(() => choiceHeading.current?.focus());
  }

  return (
    <div className="pt-world">
      <PatientHeader clinic={clinic} />
      {result.success && result.summary ? <BookingSuccess summary={result.summary} schedulingZone={schedulingZone} /> : (
        <main className="pt-frame pt-booking">
          {stage === "Layanan" && <section className="pt-hero" aria-labelledby="booking-intro">
            <div className="pt-hero-copy">
              <h1 id="booking-intro" className="pt-title">Buat janji temu.</h1>
              <p>Pilih praktisi, layanan, dan waktu kunjungan yang sesuai untuk Anda.</p>
            </div>
            <div className="pt-hero-photo"><Image src="/images/appointment-studio.webp" alt="" fill priority sizes="(max-width: 680px) 92vw, (max-width: 1200px) 48vw, 590px" /></div>
          </section>}
          <div className={providers.length ? "pt-booking-layout" : undefined}>
            <section className="pt-sheet pt-form-sheet">
              {providers.length > 0 && <ol className="pt-progress" aria-label="Langkah reservasi">
                {stages.map((name, i) => <li key={name} data-complete={i < stageIndex} aria-current={i === stageIndex ? "step" : undefined}><span className="pt-step">{i + 1}</span>{name}</li>)}
              </ol>}
              {stage !== "Layanan" && <button className="pt-text-button" type="button" disabled={pending} onClick={() => moveTo(stage === "Jadwal" ? "Layanan" : "Jadwal")}><Arrow back /> Kembali</button>}
              <StageHeading ref={choiceHeading} tabIndex={-1} className="pt-form-heading">
                {providers.length ? headings[stage] : "Reservasi belum tersedia"}
              </StageHeading>
              {stage === "Layanan" && <>
                {!providers.length && <p className="pt-note">Belum ada layanan yang dapat dipesan. Silakan hubungi pengelola.</p>}
                {providers.length > 1 && <div className="pt-providers">
                  {providers.map(person => <button className="pt-provider" key={person.id} type="button" aria-pressed={providerId === person.id} onClick={() => chooseProvider(person.id)}>
                    <span className="pt-initial" aria-hidden="true">{person.name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("")}</span>
                    <span className="pt-option-copy"><strong>{person.name}</strong>{person.clinicName && <small>{person.clinicName}</small>}</span>
                    <span className="pt-radio" aria-hidden="true" />
                  </button>)}
                </div>}
                {provider && <div className={providers.length > 1 ? "pt-services" : undefined}>
                  {providers.length > 1 && <h3>Pilih layanan</h3>}
                  {servicesLoading ? <p role="status" className="pt-note">Memuat layanan…</p> : serviceError ? <div role="alert" className="pt-note">Layanan belum dapat dimuat. <button type="button" onClick={() => { setServiceError(false); setServicesLoading(true); setServiceRetry(value => value + 1); }}>Coba lagi</button></div> : !services.length ? <p className="pt-note">Belum ada layanan tersedia untuk praktisi ini.</p> : <div className="pt-services-list">
                    {services.map(item => <button aria-pressed={item.id === serviceId} type="button" className="pt-service" key={item.id} onClick={() => {
                      if (item.id !== serviceId) { setServiceId(item.id); setDate(null); setTime(null); setSlots([]); }
                    }}>
                      <span className="pt-radio" aria-hidden="true" />
                      <span className="pt-option-copy"><strong>{item.color && <span className="pt-service-color" aria-hidden="true" style={{ backgroundColor: item.color }} />}{item.name}</strong>{item.description && <small>{item.description}</small>}<small>{item.duration} menit</small></span>
                      <span className="pt-service-price">{item.price ? formatRupiah(item.price) : "Gratis"}{item.dueNow > 0 && item.dueNow < item.price && <small>DP {item.dpPercentage}%</small>}</span>
                    </button>)}
                  </div>}
                  {services.length > 0 && <div className="pt-controls"><button className="pt-primary" disabled={!service} onClick={() => moveTo("Jadwal")}>Pilih jadwal <Arrow /></button></div>}
                </div>}
              </>}
              {stage === "Jadwal" && <>
                {serviceId && <NearestSlots key={serviceId} serviceId={serviceId} zone={schedulingZone}
                  selected={date && time ? format(date, "yyyy-MM-dd") + "T" + time : null} onSelect={chooseSuggested} />}
                <CalendarPicker key={date ? format(date, "yyyy-MM") : todayLabel} selected={date} onSelect={chooseDate} todayLabel={todayLabel} />
                {date && <section className="pt-times" aria-label="Pilih waktu">
                  <h3>Waktu tersedia <small className="pt-help">({schedulingZone})</small></h3>
                  {slotsLoading ? <p role="status" className="pt-note">Memuat jadwal…</p> : slotError ? <div role="alert" className="pt-note">{slotError} <button onClick={() => {setSlotsLoading(true); setSlotRetry(value => value + 1);}}>Coba lagi</button></div>
                    : slots.some(slot => slot.available) ? <div className="pt-time-grid">{slots.map(slot => <button key={slot.startTime} type="button" aria-pressed={slot.startTime === time} disabled={!slot.available} onClick={() => setTime(slot.startTime)}>{slot.startTime}</button>)}</div>
                    : <p role="status" className="pt-note">{slots.length ? "Semua slot telah terisi." : "Tidak ada jadwal operasional pada tanggal ini."} Pilih tanggal lain.</p>}
                </section>}
                <div className="pt-controls"><button className="pt-primary" disabled={!time || slotsLoading || !!slotError} onClick={() => moveTo("Data diri")}>Lanjut isi data diri <Arrow /></button></div>
              </>}
              {stage === "Data diri" && service && date && time && <form action={formAction} className="pt-form">
                <input type="hidden" name="expectedTotal" value={service.price} />
                <input type="hidden" name="expectedDueNow" value={service.dueNow} />
                <input type="hidden" name="serviceTypeId" value={service.id} />
                <input type="hidden" name="date" value={format(date, "yyyy-MM-dd")} />
                <input type="hidden" name="startTime" value={time} />
                <label htmlFor="patientName">Nama lengkap</label><input id="patientName" name="patientName" autoComplete="name" value={details.name} onChange={e => setDetails({ ...details, name: e.target.value })} required />
                <label htmlFor="patientPhone">Nomor WhatsApp</label><input id="patientPhone" name="patientPhone" type="tel" autoComplete="tel" placeholder="08xxxxxxxxxx" value={details.phone} onChange={e => setDetails({ ...details, phone: e.target.value })} required />
                <label htmlFor="patientNotes">Catatan <small>(opsional)</small></label><textarea id="patientNotes" name="patientNotes" rows={3} value={details.notes} onChange={e => setDetails({ ...details, notes: e.target.value })} />
                {result.error && <p className="pt-notice-error" role="alert">{result.error}</p>}
                <section className="pt-review-appointment" aria-label="Janji yang dipilih">
                  <h3>{service.name}</h3><p>{provider?.name}</p>
                  <p>{fullDate(date)} · {time} {schedulingZone}</p>
                </section>
                <dl className="pt-price-breakdown" aria-label="Rincian biaya sebelum konfirmasi">
                  <DetailLine label="Total">{service.price ? formatRupiah(service.price) : "Gratis"}</DetailLine>
                  {service.price > 0 && <>
                    <DetailLine label="Bayar sekarang">{formatRupiah(service.dueNow)}</DetailLine>
                    <DetailLine label="Sisa di kasir">{formatRupiah(service.price - service.dueNow)}</DetailLine>
                  </>}
                </dl>
                <div className="pt-controls"><button className="pt-primary" disabled={pending} type="submit">{pending ? "Memproses reservasi…" : "Konfirmasi reservasi"} <Arrow /></button></div>
              </form>}
            </section>
            {providers.length > 0 && <aside className="pt-summary" data-final={stage === "Data diri"} aria-label="Ringkasan pilihan">
              <h2>Ringkasan reservasi</h2>
              <dl className="pt-details">
                <DetailLine label="Praktisi">{provider?.name || "Belum dipilih"}</DetailLine>
                <DetailLine label="Layanan">{service?.name || "Belum dipilih"}</DetailLine>
                <DetailLine label="Jadwal">{date ? format(date, "d MMM yyyy", { locale: localeId }) : "Belum dipilih"}{time && <><br />{time} {schedulingZone}</>}</DetailLine>
                {service && stage !== "Data diri" && <DetailLine label="Total layanan">{service.price ? formatRupiah(service.price) : "Gratis"}</DetailLine>}
              </dl>
            </aside>}
          </div>
        </main>
      )}
    </div>
  );
}
