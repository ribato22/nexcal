import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { AdminSidebar } from "@/components/admin/sidebar";

const appName = process.env.NEXT_PUBLIC_APP_NAME || "NexCal";

export const metadata: Metadata = {
  title: { default: "Ruang kerja", template: `%s — ${appName}` },
  description: `Ruang kerja ${appName} untuk mengelola reservasi dan penerimaan.`,
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return (
    <div className="nc-workspace">
      <AdminSidebar user={session.user} />
      <main id="konten" tabIndex={-1} className="nc-workspace-main"><div className="nc-workspace-inner">{children}</div></main>
    </div>
  );
}
