import "@/components/admin/operations.css";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getBookings } from "@/actions/admin-bookings";
import { BookingFilters, BookingTable } from "@/components/admin/booking-table";
import { auth } from "@/lib/auth";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function BookingsPage({ searchParams }: PageProps) {
  const [params, session] = await Promise.all([searchParams, auth()]);
  if (!session?.user) redirect("/login");
  const status = typeof params.status === "string" ? params.status : "ALL";
  const search = typeof params.search === "string" ? params.search : "";
  const reviewOnly = params.payment === "REVIEW";
  const missingCheckout = params.checkout === "missing";
  const reminderAttention = params.reminder === "attention";
  const inactiveUpcoming = params.provider === "inactive";
  const day = params.day === "today" || params.day === "tomorrow" || params.day === "next-two-days" ? params.day : "all";
  const reception = session?.user?.role === "RECEPTIONIST";
  const owner = session.user.role === "OWNER";
  const visitId = params.visit === undefined ? undefined : typeof params.visit === "string" ? params.visit : "";

  const { rows, total, page, pageCount, hasInactiveUpcoming } = await getBookings({
    visitId,
    status: status !== "ALL" ? status : undefined,
    search: search || undefined,
    reviewOnly, missingCheckout, reminderAttention, inactiveUpcoming, day, page: typeof params.page === "string" ? Number(params.page) : 1,
  });
  function pageHref(number: number) {
    const query = new URLSearchParams();
    if (search) query.set("search", search);
    if (status !== "ALL") query.set("status", status);
    if (reviewOnly) query.set("payment", "REVIEW");
    if (missingCheckout) query.set("checkout", "missing");
    if (reminderAttention) query.set("reminder", "attention");
    if (inactiveUpcoming) query.set("provider", "inactive");
    if (day !== "all") query.set("day", day);
    query.set("page", String(number));
    return "/admin/bookings?" + query.toString();
  }

  return (
    <div className="nc-page ops-page">
      <header className="ops-header">
        <div><h1 className="nc-title">Reservasi</h1>
          <p>{reception ? "Cari pasien dan kelola jadwal kunjungan klinik." : "Kelola jadwal kunjungan, status reservasi, dan pelunasan pasien."}</p></div>
      </header>
      {hasInactiveUpcoming && !inactiveUpcoming && <p className="ops-notice">
        Ada jadwal mendatang yang perlu ditindaklanjuti. <Link className="ops-detail-trigger" href="/admin/bookings?provider=inactive">Kunjungan praktisi nonaktif</Link>
      </p>}
      <section className="ops-sheet ops-reservations" aria-label="Daftar reservasi">
        <div className="ops-sheet-head"><h2 id="booking-list-title" tabIndex={-1}>{owner && missingCheckout ? "Tautan pembayaran belum tersedia" : reminderAttention ? "Pengingat perlu diperiksa" : inactiveUpcoming ? "Kunjungan praktisi nonaktif" : reviewOnly ? "Pembayaran perlu ditinjau" : "Daftar reservasi"}</h2>
          <span className="ops-count">{total} reservasi</span></div>
        {owner && missingCheckout && total > 0 && <p className="ops-notice">Pilih nama pasien untuk memulihkan tautan pembayaran pada reservasinya.</p>}
        {inactiveUpcoming && <p className="ops-notice">Hubungi pasien untuk menyepakati praktisi dan jadwal pengganti. <Link className="ops-detail-trigger" href="/admin/bookings">Semua reservasi</Link></p>}
        {visitId !== undefined ? <p className="ops-notice">
          {(owner || reception) && <Link className="ops-detail-trigger" href="/admin/today">Kembali ke Hari ini</Link>}{" "}
          <Link className="ops-detail-trigger" href="/admin/bookings">Semua reservasi</Link>
        </p> : <BookingFilters key={JSON.stringify([status, search, reviewOnly, missingCheckout, reminderAttention, day, inactiveUpcoming])}
          currentStatus={status} currentSearch={search} reviewOnly={reviewOnly} missingCheckout={owner ? missingCheckout : undefined}
          reminderAttention={reminderAttention} currentDay={day} inactiveUpcoming={inactiveUpcoming} />}
        <BookingTable key={visitId} initialVisitId={visitId} bookings={rows} role={session.user.role} timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}
          reminderAttention={reminderAttention} missingCheckout={owner && missingCheckout} />
        {pageCount > 1 && <nav className="ops-booking-pages" aria-label="Halaman reservasi">
          <span>Halaman {page} dari {pageCount}</span>
          {page > 1 && <Link rel="prev" href={pageHref(page - 1)}>Sebelumnya</Link>}
          {page < pageCount && <Link rel="next" href={pageHref(page + 1)}>Berikutnya</Link>}
        </nav>}
      </section>
    </div>
  );
}
