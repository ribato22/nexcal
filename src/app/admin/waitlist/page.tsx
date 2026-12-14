import "@/components/admin/operations.css";
import "@/components/admin/waitlist.css";
import { redirect } from "next/navigation";
import { readWaitlist } from "@/actions/waitlist";
import { Waitlist } from "@/components/admin/waitlist";

export default async function WaitlistPage({ searchParams }: {
  searchParams: Promise<{ page?: string; past?: string }>;
}) {
  const { page, past } = await searchParams;
  const data = await readWaitlist(Number(page), past === "1");
  if (!data) redirect("/admin/bookings");
  return <Waitlist key={data.past ? "past" : "upcoming"} data={data} />;
}
