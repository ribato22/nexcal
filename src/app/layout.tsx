import type { Metadata } from "next";
import "./globals.css";

const appName = process.env.NEXT_PUBLIC_APP_NAME || "NexCal";
export const metadata: Metadata = {
  title: { default: appName, template: `%s — ${appName}` },
  description: "Reservasi layanan, pengelolaan jadwal, dan pencatatan penerimaan dalam satu ruang kerja.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="id"><body className="font-sans antialiased">{children}</body></html>;
}
