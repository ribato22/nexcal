import { createHash } from "node:crypto";
import { getActiveServices, getProviders } from "@/actions/slots";
import { BookingWizard, type ReturnVisitSelection } from "@/components/booking/booking-wizard";
import "@/components/booking/patient.css";
import { format } from "date-fns";

export const dynamic = "force-dynamic";

export default async function BookingPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [providers, { practitioner, service }] = await Promise.all([getProviders(), searchParams]);
  let returnVisit: ReturnVisitSelection = null;
  if (practitioner !== undefined || service !== undefined) {
    returnVisit = "unavailable";
    if (typeof practitioner === "string" && typeof service === "string" && service &&
        providers.some(provider => provider.id === practitioner)) {
      const services = await getActiveServices(practitioner);
      if (services.some(item => item.id === service)) {
        returnVisit = { practitioner, service, services };
      }
    }
  }

  // Reset the patient form across different links, including two different invalid links.
  // Keep unrecognized query values out of the rendered page.
  const formKey = createHash("sha256").update(JSON.stringify([practitioner, service, returnVisit === "unavailable"])).digest("hex");
  return <BookingWizard key={formKey} providers={providers} returnVisit={returnVisit}
    schedulingZone={Intl.DateTimeFormat().resolvedOptions().timeZone} todayLabel={format(new Date(), "yyyy-MM-dd")} />;
}
