import "@/components/admin/operations.css";
import { getBookings } from "@/actions/admin-bookings";
import { BookingFilters, BookingTable } from "@/components/admin/booking-table";
import { auth } from "@/lib/auth";

interface PageProps {
  searchParams: Promise<{ status?: string; search?: string }>;
}

export default async function BookingsPage({ searchParams }: PageProps) {
  const [params, session] = await Promise.all([searchParams, auth()]);
  const status = params.status || "ALL";
  const search = params.search || "";
  const isOwner = session?.user?.role === "OWNER";

  const bookings = await getBookings({
    status: status !== "ALL" ? status : undefined,
    search: search || undefined,
  });

  return (
    <div className="nc-page ops-page">
      <header className="ops-header">
        <div><h1 className="nc-title">Reservasi</h1>
          <p>Kelola jadwal kunjungan, status reservasi, dan pelunasan pasien.</p></div>
      </header>
      <section className="ops-sheet ops-reservations" aria-label="Daftar reservasi">
        <div className="ops-sheet-head"><h2>Daftar reservasi</h2>
          <span className="ops-count">{bookings.length} reservasi</span></div>
        <BookingFilters currentStatus={status} currentSearch={search} />
        <BookingTable bookings={bookings} isOwner={isOwner} timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone} />
      </section>
    </div>
  );
}
