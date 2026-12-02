import { getProviders } from "@/actions/slots";
import { BookingWizard } from "@/components/booking/booking-wizard";
import "@/components/booking/patient.css";
import { format } from "date-fns";

export const dynamic = "force-dynamic";

export default async function BookingPage() {
  const providers = await getProviders();

  return <BookingWizard providers={providers} schedulingZone={Intl.DateTimeFormat().resolvedOptions().timeZone} todayLabel={format(new Date(), "yyyy-MM-dd")} />;
}
