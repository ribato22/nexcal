import { redirect } from "next/navigation";
import { readNotifications } from "@/actions/notifications";
import { handlingMinutes } from "@/lib/notification-handling";
import { NotificationCenter } from "@/components/admin/notification-center";
import "@/components/admin/operations.css";
import "./notifications.css";

export const metadata = { title: "Notifikasi WhatsApp" };

export default async function NotificationsPage({ searchParams }: {
  searchParams: Promise<{ filter?: string; history?: string; page?: string }>;
}) {
  const params = await searchParams;
  const data = await readNotifications({
    history: params.history === "1", filter: params.filter, page: Number(params.page),
  });
  if (!data) redirect("/admin/bookings");
  return <NotificationCenter key={[data.viewer, data.history, data.filter, data.page].join("-")}
    data={data} handlingMinutes={handlingMinutes} />;
}
