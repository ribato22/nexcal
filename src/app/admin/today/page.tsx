import { redirect } from "next/navigation";
import { readDeskToday } from "@/lib/desk-today";
import { DeskToday } from "./desk-today";
import "@/components/admin/operations.css";
import "./today.css";

export const metadata = { title: "Hari ini" };

export default async function TodayPage() {
  const data = await readDeskToday();
  if (!data) redirect("/admin/bookings");
  return <DeskToday key={data.viewer} initial={data} />;
}
