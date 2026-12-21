"use client";

import { useActionState, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { addDays, addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, getDay, isBefore, isSameDay, parseISO, startOfMonth, startOfWeek, subMonths } from "date-fns";
import { id as localeId } from "date-fns/locale";
import { createBookingAction, type BookingResult } from "@/actions/booking";
import { getActiveServices, getAvailableSlotsAction, getNearestSlotsAction } from "@/actions/slots";
import { formatRupiah, missingCheckoutMessage } from "./payment-details";
import { DetailLine, PatientHeader } from "./patient-header";
import { ambiguousPhoneChoices, normalizeReminderPhone } from "@/lib/reminder-phone";
import { WaitlistRequest } from "./waitlist-request";

interface Provider { id: string; name: string; clinicName: string | null }
type Service = Awaited<ReturnType<typeof getActiveServices>>[number];
export type ReturnVisitSelection = { practitioner: string; service: string; services: Service[] } | "unavailable" | null;
type TimeSlot = Awaited<ReturnType<typeof getAvailableSlotsAction>>["slots"][number];
type Stage = "Layanan" | "Jadwal" | "Data diri";
const stages: Stage[] = ["Layanan", "Jadwal", "Data diri"];
const fullDate = (day: Date) => format(day, "EEEE, d MMMM yyyy", { locale: localeId });
type SuggestedTime = Awaited<ReturnType<typeof getNearestSlotsAction>>["suggestions"][number];

function NearestSlots({ serviceId, zone, selected, onSelect, onUnavailable }: {
  serviceId: string; zone: string; selected: string | null; onSelect: (slot: SuggestedTime) => void;
  onUnavailable?: () => void;
}) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof getNearestSlotsAction>> | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    getNearestSlotsAction(serviceId).then(value => {
      if (active) {
        setResult(value);
        if (value.serviceUnavailable) onUnavailable?.();
      }
    }).catch(() => {
      if (active) setResult({ suggestions: [], error: "Jadwal terdekat belum dapat dimuat." });
    });
    return () => { active = false; };
  }, [serviceId, retry, onUnavailable]);
  return <section className="pt-nearest" aria-label="Jadwal terdekat">
    <h3>Jadwal terdekat <small className="pt-help">({zone})</small></h3>
    {!result ? <p role="status" className="pt-help">Memeriksa ketersediaan…</p>
      : result.error ? <p className="pt-note" role="alert">{result.error} <button type="button" onClick={() => { setResult(null); setRetry(value => value + 1); }}>Coba lagi</button></p>
      : result.suggestions.length ? <div className="pt-nearest-options">{result.suggestions.map(slot => {
        const key = slot.date + "T" + slot.startTime;
        return <button key={key} type="button" aria-pressed={key === selected} onClick={() => onSelect(slot)}>
          <strong>{slot.startTime}</strong><span>{format(parseISO(slot.date), "EEE, d MMM", { locale: localeId })}</span>
          <svg className="pt-slot-check" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 8 3 3 7-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>;
      })}</div> : <p className="pt-help">Belum ada jadwal dalam 30 hari ke depan. Pilih tanggal lain di kalender.</p>}
  </section>;
}

function Arrow({ back = false }: { back?: boolean }) {
  return <svg className={back ? "pt-arrow pt-back" : "pt-arrow"} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function CalendarPicker({ selected, todayLabel, onSelect }: { selected: Date | null; todayLabel: string; onSelect: (day: Date) => void }) {
  const today = parseISO(todayLabel);
  const [cursor, setCursor] = useState(() => selected && !isBefore(selected, today) ? selected : today);
  const month = startOfMonth(cursor);
  const grid = useRef<HTMLDivElement>(null);
  const focusDay = useRef(false);
  const days = eachDayOfInterval({ start: month, end: endOfMonth(month) });
  useEffect(() => {
    if (focusDay.current) {
      focusDay.current = false;
      grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
    }
  }, [cursor]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, day: Date) {
    let next: Date;
    switch (event.key) {
      case "ArrowLeft": next = addDays(day, -1); break;
      case "ArrowRight": next = addDays(day, 1); break;
      case "ArrowUp": next = addDays(day, -7); break;
      case "ArrowDown": next = addDays(day, 7); break;
      case "Home": next = startOfWeek(day); break;
      case "End": next = endOfWeek(day); break;
      case "PageUp": next = subMonths(day, 1); break;
      case "PageDown": next = addMonths(day, 1); break;
      default: return;
    }
    event.preventDefault();
    focusDay.current = true;
    setCursor(isBefore(next, today) ? today : next);
  }

  return (
    <section aria-label="Tanggal reservasi" className="pt-calendar">
      <div className="pt-calendar-top">
        <h3 aria-live="polite">{format(month, "MMMM yyyy", { locale: localeId })}</h3>
        <div>
          <button type="button" aria-label="Bulan sebelumnya" disabled={!isBefore(startOfMonth(today), month)} onClick={() => { const previous = subMonths(month, 1); setCursor(isBefore(previous, today) ? today : previous); }}><Arrow back /></button>
          <button type="button" aria-label="Bulan berikutnya" onClick={() => setCursor(addMonths(month, 1))}><Arrow /></button>
        </div>
      </div>
      <div ref={grid} className="pt-dates" role="group" aria-label="Pilih tanggal. Gunakan tombol panah untuk berpindah tanggal.">
        {["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"].map(name => <span className="pt-weekday" key={name}>{name}</span>)}
        {Array.from({ length: getDay(month) }, (_, index) => <span key={index} />)}
        {days.map(day => (
          <button key={day.toISOString()} type="button" disabled={isBefore(day, today)}
            aria-current={isSameDay(day, today) ? "date" : undefined} aria-label={fullDate(day)}
            tabIndex={isSameDay(day, cursor) ? 0 : -1} onKeyDown={event => navigate(event, day)}
            aria-pressed={!!selected && isSameDay(day, selected)} onClick={() => { setCursor(day); onSelect(day); }}>
            {format(day, "d")}
          </button>
        ))}
      </div>
    </section>
  );
}

function BookingSuccess({ summary, schedulingZone, onStartOver }: { summary: NonNullable<BookingResult["summary"]>; schedulingZone: string; onStartOver: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  const total = summary.totalPrice ?? 0;
  const due = summary.paymentAmount ?? 0;
  const deposit = due > 0 && due < total;
  return (
    <main className="pt-frame pt-complete">
      <h1 ref={title} tabIndex={-1} className="pt-title">Reservasi tercatat.</h1>
      <p className="pt-intro">Terima kasih, {summary.patientName}. {due > 0 ? "Reservasi Anda menunggu pembayaran." : "Anda akan mendapat konfirmasi dari pengelola."}</p>
      <section className="pt-sheet" aria-label="Ringkasan reservasi">
        <h2>{summary.serviceName}</h2>
        <dl className="pt-details">
          <DetailLine label="Tanggal">{fullDate(parseISO(summary.date))}</DetailLine>
          <DetailLine label="Waktu">{summary.time} {schedulingZone}</DetailLine>
          {summary.reminderPreference && <DetailLine label="Pengingat WhatsApp">{summary.reminderPreference === "requested" ? "Dipilih untuk janji terkonfirmasi" : "Tidak tersedia untuk janji ini"}</DetailLine>}
          {total > 0 && <DetailLine label="Total layanan">{formatRupiah(total)}</DetailLine>}
          {total > 0 && due === 0 && <DetailLine label="Bayar di kasir">{formatRupiah(total)}</DetailLine>}
          {deposit && <><DetailLine label="DP yang ditagihkan">{formatRupiah(due)}</DetailLine><DetailLine label="Sisa setelah DP dibayar">{formatRupiah(total - due)}</DetailLine></>}
          {summary.paymentDueAt && <DetailLine label="Batas pembayaran">{new Intl.DateTimeFormat("id-ID", {
            timeZone: schedulingZone, dateStyle: "long", timeStyle: "short",
          }).format(new Date(summary.paymentDueAt))} {schedulingZone}</DetailLine>}
        </dl>
        {due > 0 && (summary.paymentUrl
          ? <a href={summary.paymentUrl} className="pt-primary">{deposit ? "Bayar DP" : "Bayar sekarang"} {formatRupiah(due)} <Arrow /></a>
          : <p className="pt-note">{missingCheckoutMessage}</p>)}
        {summary.manageUrl && <div className="pt-manage-link"><a href={summary.manageUrl} className="pt-secondary">Kelola Reservasi Anda <Arrow /></a><p className="pt-help">Simpan tautan ini untuk melihat status, mengubah jadwal, atau membatalkan reservasi.</p></div>}
      </section>
      <button type="button" className="pt-text-button" onClick={onStartOver}>Buat reservasi lain <Arrow /></button>
    </main>
  );
}

export function BookingWizard({ providers, schedulingZone, todayLabel, returnVisit }: {
  providers: Provider[]; schedulingZone: string; todayLabel: string; returnVisit: ReturnVisitSelection;
}) {
  const selection = returnVisit && returnVisit !== "unavailable" ? returnVisit : null;
  const singleProvider = !returnVisit && providers.length === 1 ? providers[0].id : null;
  const [providerId, setProviderId] = useState<string | null>(selection?.practitioner ?? singleProvider);
  const [services, setServices] = useState<Service[]>(selection?.services ?? []);
  const [serviceRequest, setServiceRequest] = useState<{ id: string } | null>(singleProvider ? { id: singleProvider } : null);
  const [servicesLoading, setServicesLoading] = useState(!!singleProvider);
  const [serviceError, setServiceError] = useState(false);
  const [serviceId, setServiceId] = useState<string | null>(selection?.service ?? null);
  const [date, setDate] = useState<Date | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [slots, setSlots] = useState<TimeSlot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotError, setSlotError] = useState<string | null>(null);
  const [slotRetry, setSlotRetry] = useState(0);
  const [stage, setStage] = useState<Stage>(selection ? "Jadwal" : "Layanan");
  const [direction, setDirection] = useState<"initial" | "forward" | "back">("initial");
  const [calendarOpen, setCalendarOpen] = useState(!!selection);
  // Availability enforces expired payment holds. A return link waits for a person to request it.
  const [showNearest, setShowNearest] = useState(!selection);
  const [suggested, setSuggested] = useState<SuggestedTime | null>(null);
  const [details, setDetails] = useState({ name: "", phone: "", notes: "" });
  const [reminderSelection, setReminderSelection] = useState("");
  const [result, formAction, pending] = useActionState(createBookingAction, { success: false, error: null, bookingId: null, summary: null });
  const choiceHeading = useRef<HTMLHeadingElement>(null);
  const stageIndex = stages.indexOf(stage);
  const provider = providers.find(item => item.id === providerId);
  const phoneInput = useRef<HTMLInputElement>(null);
  const phoneError = result.invalidPhone && !normalizeReminderPhone(details.phone);
  const phoneChoices = ambiguousPhoneChoices(details.phone);
  function changePhone(phone: string) {
    setDetails(current => ({ ...current, phone }));
    setReminderSelection("");
  }
  useEffect(() => {
    if (result.invalidPhone) phoneInput.current?.focus();
  }, [result]);
  const service = services.find(item => item.id === serviceId);
  const router = useRouter();
  const refreshReturnVisit = selection && selection.service === serviceId ? router.refresh : undefined;
  const showProviderChoices = providers.length > 1 || (providers.length === 1 && returnVisit === "unavailable");
  const reminderKey = service?.reminderOrganizationId && date && time ? `${service.reminderOrganizationId}/${service.id}/${format(date, "yyyy-MM-dd")}/${time}/${details.phone}` : "";
  const showReminder = !!reminderKey && slots.some(slot => slot.startTime === time && slot.reminderEligible);
  const clinic = providers[0]?.clinicName && providers.every(item => item.clinicName === providers[0].clinicName) ? providers[0].clinicName : null;
  const StageHeading = providers.length ? "h2" : "h1";
  const headings = {
    Layanan: showProviderChoices ? "Pilih praktisi" : "Pilih layanan",
    Jadwal: "Pilih jadwal",
    "Data diri": "Data diri Anda",
  };

  useEffect(() => {
    if (!serviceRequest) return;
    let active = true;
    getActiveServices(serviceRequest.id).then(items => {
      if (active) { setServices(items); setServicesLoading(false); }
    }).catch(() => {
      if (active) { setServiceError(true); setServicesLoading(false); }
    });
    return () => { active = false; };
  }, [serviceRequest]);

  useEffect(() => {
    if (!serviceId || !date) return;
    let active = true;
    getAvailableSlotsAction(format(date, "yyyy-MM-dd"), serviceId).then(data => {
      if (active) {
        setSlots(data.slots); setSlotError(data.error); setSlotsLoading(false);
        setTime(previous => data.slots.some(slot => slot.available && slot.startTime === previous) ? previous : null);
        if (data.serviceUnavailable) refreshReturnVisit?.();
      }
    }).catch(() => {
      if (active) { setSlotError("Jadwal belum dapat dimuat. Silakan coba lagi."); setSlotsLoading(false); setTime(null); }
    });
    return () => { active = false; };
  }, [serviceId, date, slotRetry, refreshReturnVisit]);

  function chooseProvider(id: string) {
    if (id === providerId) return;
    setProviderId(id); setServiceId(null); setDate(null); setTime(null); setServices([]); setSlots([]);
    setCalendarOpen(false); setSuggested(null); setServiceRequest({ id });
    setServicesLoading(true); setServiceError(false);
  }
  function chooseDate(day: Date) {
    setSuggested(null);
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
    setCalendarOpen(false);
    setSuggested(slot);
    setTime(slot.startTime);
  }
  function moveTo(next: Stage) {
    if (next === "Jadwal") setShowNearest(true);
    setDirection(stages.indexOf(next) < stageIndex ? "back" : "forward");
    setStage(next);
    requestAnimationFrame(() => choiceHeading.current?.focus());
  }

  return (
    <div className="pt-world">
      <PatientHeader clinic={clinic} />
      {result.success && result.summary ? <BookingSuccess summary={result.summary} schedulingZone={schedulingZone}
        onStartOver={() => { if (returnVisit) router.push("/"); else window.location.reload(); }} /> : (
        <main className="pt-frame pt-booking">
          {providers.length > 0 && <section className="pt-hero" aria-labelledby="booking-intro">
            <div className="pt-hero-copy">
              <h1 id="booking-intro" className="pt-title">Buat <em>janji temu.</em></h1>
              <p>Pilih praktisi, layanan, dan waktu kunjungan yang sesuai untuk Anda.</p>
            </div>
            <div className="pt-hero-photo"><Image src="/images/appointment-studio.webp" alt="" fill priority sizes="(max-width: 680px) 92vw, (max-width: 1200px) 48vw, 590px" /></div>
          </section>}
          <div className={providers.length ? "pt-booking-layout" : undefined}>
            <section className="pt-sheet pt-form-sheet">
              {providers.length > 0 && <ol className="pt-progress" aria-label="Langkah reservasi" style={{ "--pt-progress": (stageIndex + 1) / stages.length } as CSSProperties}>
                {stages.map((name, i) => <li key={name} data-complete={i < stageIndex} aria-current={i === stageIndex ? "step" : undefined}>
                  {i < stageIndex ? <button type="button" disabled={pending} aria-label={`Kembali ke langkah ${name}`} onClick={() => moveTo(name)}>
                    <span className="pt-step" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none"><path d="m3 8 3 3 7-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span>{name}
                  </button> : <><span className="pt-step" aria-hidden="true">{i + 1}</span>{name}</>}
                </li>)}
              </ol>}
              <div className="pt-stage" key={stage} data-direction={direction}>
              {stage !== "Layanan" && <button className="pt-text-button" type="button" disabled={pending} onClick={() => moveTo(stage === "Jadwal" ? "Layanan" : "Jadwal")}><Arrow back /> Kembali</button>}
              <StageHeading ref={choiceHeading} tabIndex={-1} className="pt-form-heading">
                {providers.length ? headings[stage] : "Reservasi belum tersedia"}
              </StageHeading>
              {stage === "Layanan" && <>
                {!providers.length && <p className="pt-note">Belum ada layanan yang dapat dipesan. Silakan hubungi pengelola.</p>}
                {returnVisit === "unavailable" && !providerId && <p role="status" className="pt-note">Praktisi atau layanan pada tautan ini tidak tersedia. Silakan pilih kembali.</p>}
                {showProviderChoices && <div className="pt-providers">
                  {providers.map(person => <button className="pt-provider" key={person.id} type="button" aria-pressed={providerId === person.id} onClick={() => chooseProvider(person.id)}>
                    <span className="pt-initial" aria-hidden="true">{person.name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("")}</span>
                    <span className="pt-option-copy"><strong>{person.name}</strong>{person.clinicName && <small>{person.clinicName}</small>}</span>
                    <span className="pt-radio" aria-hidden="true" />
                  </button>)}
                </div>}
                {provider && <div className={showProviderChoices ? "pt-services" : undefined}>
                  {showProviderChoices && <h3>Pilih layanan</h3>}
                  {servicesLoading ? <p role="status" className="pt-note">Memuat layanan…</p> : serviceError ? <div role="alert" className="pt-note">Layanan belum dapat dimuat. <button type="button" onClick={() => { setServiceError(false); setServicesLoading(true); setServiceRequest({ id: provider.id }); }}>Coba lagi</button></div> : !services.length ? <p className="pt-note">Belum ada layanan tersedia untuk praktisi ini.</p> : <div className="pt-services-list">
                    {services.map(item => <button aria-pressed={item.id === serviceId} type="button" className="pt-service" key={item.id} onClick={() => {
                      if (item.id !== serviceId) { setServiceId(item.id); setDate(null); setTime(null); setSlots([]); setCalendarOpen(false); setSuggested(null); }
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
                {selection && service && provider && <p className="pt-help">{provider.name} · {service.name}</p>}
                {serviceId && (showNearest ? <NearestSlots key={serviceId} serviceId={serviceId} zone={schedulingZone}
                  selected={date && time ? format(date, "yyyy-MM-dd") + "T" + time : null} onSelect={chooseSuggested} onUnavailable={refreshReturnVisit} />
                  : <button type="button" className="pt-text-button" onClick={() => setShowNearest(true)}>Lihat jadwal terdekat <Arrow /></button>)}
                <details className="pt-calendar-disclosure" open={calendarOpen} onToggle={event => setCalendarOpen(event.currentTarget.open)}>
                  <summary><svg className="pt-calendar-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2.5" y="4" width="15" height="13.5" rx="2" /><path d="M6 2.5V6m8-3.5V6M3 8.5h14" /></svg>
                    Pilih lewat kalender
                    <svg className="pt-chevron" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5 8 5 5 5-5" /></svg>
                  </summary>
                  {calendarOpen && <CalendarPicker selected={date} onSelect={chooseDate} todayLabel={todayLabel} />}
                {calendarOpen && date && <section className="pt-times" aria-label="Pilih waktu">
                  <h3>Jam kunjungan <small className="pt-help">({schedulingZone})</small></h3>
                  {slotsLoading ? <p role="status" className="pt-note">Memuat jadwal…</p> : slotError ? <div role="alert" className="pt-note">{slotError} <button onClick={() => {setSlotsLoading(true); setSlotRetry(value => value + 1);}}>Coba lagi</button></div>
                    : slots.some(slot => slot.available) ? <div className="pt-time-grid">{slots.map(slot => (
                      <button key={slot.startTime} type="button" aria-pressed={slot.startTime === time} disabled={!slot.available}
                        onClick={() => { setSuggested(null); setTime(slot.startTime); }}>
                        {slot.startTime}
                        {!slot.available && <small>Tidak tersedia</small>}
                      </button>
                    ))}</div>
                    : <p role="status" className="pt-note">{slots.length ? "Tidak ada jam yang tersedia." : "Tidak ada jadwal operasional pada tanggal ini."} Pilih tanggal lain{slots.some(slot => slot.waitlistEligible) && " atau masuk daftar tunggu"}.</p>}
                  {!slotsLoading && !slotError && service && slots.some(slot => slot.waitlistEligible) &&
                    <WaitlistRequest key={service.id + format(date, "yyyy-MM-dd")} serviceId={service.id}
                      hasSelectedTime={!!time} onOpen={() => { setTime(null); setSuggested(null); }}
                      date={format(date, "yyyy-MM-dd")} label={fullDate(date)} zone={schedulingZone}
                      times={slots.filter(slot => slot.waitlistEligible).map(slot => slot.startTime)} />}
                </section>}
                </details>
                {!calendarOpen && slotsLoading && <p role="status" className="pt-help pt-slot-feedback">Memeriksa jadwal pilihan…</p>}
                {!calendarOpen && slotError && <p role="alert" className="pt-note">{slotError} <button type="button" onClick={() => {setSlotsLoading(true); setSlotRetry(value => value + 1);}}>Coba lagi</button></p>}
                {suggested && date && suggested.date === format(date, "yyyy-MM-dd") && !slotsLoading && !slotError && !time && <p role="status" className="pt-note">Waktu yang Anda pilih sudah tidak tersedia. Pilih jadwal lain.</p>}
                <div className="pt-controls"><button className="pt-primary" disabled={!time || slotsLoading || !!slotError} onClick={() => moveTo("Data diri")}>Lanjut isi data diri <Arrow /></button></div>
              </>}
              {stage === "Data diri" && service && date && time && <form action={formAction} className="pt-form">
                <input type="hidden" name="expectedTotal" value={service.price} />
                <input type="hidden" name="expectedDueNow" value={service.dueNow} />
                <input type="hidden" name="serviceTypeId" value={service.id} />
                <input type="hidden" name="date" value={format(date, "yyyy-MM-dd")} />
                <input type="hidden" name="startTime" value={time} />
                <label htmlFor="patientName">Nama lengkap</label><input id="patientName" name="patientName" autoComplete="name" minLength={2} maxLength={100} value={details.name} onChange={e => setDetails({ ...details, name: e.target.value })} required />
                <label htmlFor="patientPhone">Nomor WhatsApp</label>
                <input ref={phoneInput} id="patientPhone" name="patientPhone" type="tel" autoComplete="tel" maxLength={32}
                  aria-describedby="patient-phone-help" aria-invalid={phoneError || undefined} placeholder="08xxxxxxxxxx"
                  value={details.phone} onChange={e => changePhone(e.target.value)} required />
                {phoneChoices ? <fieldset className="pt-phone-choices" disabled={pending}>
                  <legend>Pilih nomor tujuan WhatsApp</legend>
                  <p id="patient-phone-help" role={phoneError ? "alert" : undefined}>
                    {phoneError ? "Reservasi belum dibuat. " : "Kode negara belum jelas. "}
                    Pilih nomor lengkap Anda atau perbaiki isian di atas.
                  </p>
                  {([["Indonesia", phoneChoices.indonesia], ["Internasional", phoneChoices.international]] as const).map(([label, number]) =>
                    <button type="button" key={label} onClick={() => {
                      changePhone(number);
                      phoneInput.current?.focus();
                    }}>{label} <bdi>{number}</bdi></button>)}
                </fieldset> : phoneError
                  ? <p id="patient-phone-help" className="pt-notice-error" role="alert">{result.error}</p>
                  : <small id="patient-phone-help" className="pt-help">Gunakan 08 untuk Indonesia atau + dan kode negara untuk nomor luar negeri.</small>}
                {showReminder && <div className="pt-reminder-choice">
                  <input type="hidden" name="expectedReminderOrganizationId" value={service.reminderOrganizationId ?? ""} />
                  <input type="checkbox" id="patientReminder" name="whatsappReminderOptIn"
                    checked={reminderSelection === reminderKey} aria-describedby="patient-reminder-help"
                    onChange={event => setReminderSelection(event.target.checked ? reminderKey : "")} />
                  <div><label htmlFor="patientReminder">Ingatkan saya lewat WhatsApp</label>
                    <p id="patient-reminder-help">{service.reminderClinicName} akan mengirim pengingat ke nomor di atas 24 jam sebelum janji yang sudah dikonfirmasi.</p>
                  </div>
                </div>}
                <label htmlFor="patientNotes">Catatan <small>(opsional)</small></label><textarea id="patientNotes" name="patientNotes" rows={3} maxLength={500} value={details.notes} onChange={e => setDetails({ ...details, notes: e.target.value })} />
                {result.error && !result.invalidPhone && <p className="pt-notice-error" role="alert">{result.error}</p>}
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
              </div>
            </section>
            {providers.length > 0 && <aside className="pt-summary" data-final={stage === "Data diri"} aria-label="Ringkasan pilihan">
              <h2>Ringkasan reservasi</h2>
              {date && <div className="pt-slip-date">
                <time dateTime={format(date, "yyyy-MM-dd")} aria-hidden="true">
                  <span>{format(date, "MMM", { locale: localeId })}</span><strong>{format(date, "d")}</strong>
                </time>
                <div><strong>{format(date, "EEEE, d MMMM yyyy", { locale: localeId })}</strong>
                  <p>{time ? `${time} ${schedulingZone}` : "Pilih jam kunjungan"}</p></div>
              </div>}
              <dl className="pt-details">
                <DetailLine label="Praktisi">{provider?.name || "Belum dipilih"}</DetailLine>
                <DetailLine label="Layanan">{service?.name || "Belum dipilih"}</DetailLine>
                {!date && <DetailLine label="Jadwal">Belum dipilih</DetailLine>}
                {service && stage !== "Data diri" && <DetailLine label="Total layanan">{service.price ? formatRupiah(service.price) : "Gratis"}</DetailLine>}
              </dl>
            </aside>}
          </div>
        </main>
      )}
    </div>
  );
}
