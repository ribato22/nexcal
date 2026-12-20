import { redirect } from "next/navigation";
import { readNotifications } from "@/actions/notifications";
import { handlingMinutes } from "@/lib/notification-handling";
import { NotificationCenter } from "@/components/admin/notification-center";
import "@/components/admin/operations.css";
import "./notifications.css";

export const metadata = { title: "Notifikasi WhatsApp" };

export default async function NotificationsPage({ searchParams }: {
  searchParams: Promise<{ filter?: string; history?: string; page?: string; case?: string }>;
}) {
  const params = await searchParams;
  const data = await readNotifications({
    history: params.history === "1", filter: params.filter, page: Number(params.page), caseId: params.case,
  });
  if (!data) redirect("/admin/bookings");
  return <NotificationCenter key={[data.viewer, data.history, data.filter, params.case === undefined ? data.page : "case"].join("-")}
    data={data} handlingMinutes={handlingMinutes} />;
}
