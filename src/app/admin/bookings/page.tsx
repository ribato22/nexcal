import "@/components/admin/operations.css";
import Link from "next/link";
import { getBookings } from "@/actions/admin-bookings";
import { BookingFilters, BookingTable } from "@/components/admin/booking-table";
import { auth } from "@/lib/auth";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function BookingsPage({ searchParams }: PageProps) {
  const [params, session] = await Promise.all([searchParams, auth()]);
  const status = typeof params.status === "string" ? params.status : "ALL";
  const search = typeof params.search === "string" ? params.search : "";
  const reviewOnly = params.payment === "REVIEW";
  const day = params.day === "today" || params.day === "tomorrow" ? params.day : "all";
  const reception = session?.user?.role === "RECEPTIONIST";

  const { rows, total, page, pageCount } = await getBookings({
    status: status !== "ALL" ? status : undefined,
    search: search || undefined,
    reviewOnly, day, page: typeof params.page === "string" ? Number(params.page) : 1,
  });
  function pageHref(number: number) {
    const query = new URLSearchParams();
    if (search) query.set("search", search);
    if (status !== "ALL") query.set("status", status);
    if (reviewOnly) query.set("payment", "REVIEW");
    if (day !== "all") query.set("day", day);
    query.set("page", String(number));
    return "/admin/bookings?" + query.toString();
  }

  return (
    <div className="nc-page ops-page">
      <header className="ops-header">
        <div><h1 className="nc-title">Reservasi</h1>
          <p>{reception ? "Cari pasien dan jadwalkan ulang kunjungan dengan praktisi yang sama." : "Kelola jadwal kunjungan, status reservasi, dan pelunasan pasien."}</p></div>
      </header>
      <section className="ops-sheet ops-reservations" aria-label="Daftar reservasi">
        <div className="ops-sheet-head"><h2>{reviewOnly ? "Pembayaran perlu ditinjau" : "Daftar reservasi"}</h2>
          <span className="ops-count">{total} reservasi</span></div>
        <BookingFilters key={JSON.stringify([status, search, reviewOnly, day])} currentStatus={status} currentSearch={search} reviewOnly={reviewOnly} currentDay={day} />
        <BookingTable bookings={rows} reception={reception} showProvider={reception || session?.user?.role === "OWNER"} timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone} />
        {pageCount > 1 && <nav className="ops-booking-pages" aria-label="Halaman reservasi">
          <span>Halaman {page} dari {pageCount}</span>
          {page > 1 && <Link rel="prev" href={pageHref(page - 1)}>Sebelumnya</Link>}
          {page < pageCount && <Link rel="next" href={pageHref(page + 1)}>Berikutnya</Link>}
        </nav>}
      </section>
    </div>
  );
}
