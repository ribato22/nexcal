"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { BrandMark } from "@/components/brand-mark";
import { logoutAction } from "@/actions/auth";
import "./workspace-navigation.css";

const product = process.env.NEXT_PUBLIC_APP_NAME || "NexCal";

const outlines = {
  today: "M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M9 15l2 2 4-4",
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  bookings: "M4 6.5h16V21H4z M8 3v6 M16 3v6 M4 11h16 M8 15h3 M13 15h3",
  waitlist: "M3 5h16M3 10h7M3 15h5 M21 15a5 5 0 1 1-10 0 5 5 0 0 1 10 0M16 12.5V15l1.5 1",
  health: "M3 12h4l3-8 4 16 3-8h4",
  notifications: "M18 10a6 6 0 0 0-12 0c0 4-2 5-2 7h16c0-2-2-3-2-7M10 20q2 3 4 0M12 2v2",
  schedule: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0z M12 7v5l3 2",
  services: "M3 5.5V3h8l10 10-8 8L3 11z M7.5 7.5h.1",
  staff: "M3 20v-2a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4v2 M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z M16 4a3.3 3.3 0 0 1 0 6.5 M17 14a4 4 0 0 1 4 4v2",
  reports: "M5 3h14v18l-3-2-4 2-4-2-3 2z M9 7.5h6 M9 11h6 M9 14.5h3",
  settings: "M3 7h6m4 0h8M3 17h10m4 0h4 M13 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0z M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  open: "M6 18 18 6 M7 6h11v11",
  menu: "M3 6h18M3 12h18M3 18h18",
  close: "m6 6 12 12M18 6 6 18",
  exit: "M10 4H4v16h6 M9 12h12m-4-4 4 4-4 4",
} as const;

type IconName = keyof typeof outlines;
function Icon({ name, size = 19 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={outlines[name]} /></svg>;
}

const groups = [
  { title: "Ruang kerja", items: [["dashboard","Dashboard"], ["today","Hari ini"], ["bookings","Reservasi"], ["waitlist","Daftar tunggu"], ["notifications","Notifikasi"], ["schedule","Jadwal"], ["services","Layanan"]] },
  { title: "Keuangan", items: [["reports","Laporan penerimaan"]] },
  { title: "Pengelolaan", items: [["staff","Tim staf"], ["health","Kesehatan sistem"], ["settings","Pengaturan"]] },
] as const;

type SidebarUser = { name?: string | null; email?: string | null; clinicName?: string; role?: string; organizationId?: string | null };
export function AdminSidebar({ user }: { user: SidebarUser }) {
  const pathname = usePathname();
  const desk = user.role === "RECEPTIONIST";
  function visible(slug: string) {
    if (slug === "today" || slug === "notifications") return user.role === "OWNER" || (desk && !!user.organizationId);
    if (slug === "waitlist") return !!user.organizationId && (desk || user.role === "OWNER");
    if (desk) return slug === "bookings";
    return user.role === "OWNER" || (slug !== "staff" && slug !== "health");
  }
  const home = desk ? "/admin/bookings" : "/admin/dashboard";
  const drawer = useRef<HTMLDialogElement>(null);
  const rail = useRef<HTMLElement>(null);
  const focusContent = useRef(false);
  const [isOpen, setOpen] = useState(false);
  const section = groups.flatMap(group => group.items.map(([slug,label]) => ({slug,label,group:group.title})))
    .find(item => pathname === "/admin/" + item.slug || pathname.startsWith("/admin/" + item.slug + "/"));
  const initials = (user.name || user.email || "N").trim().split(/\s+/).slice(0,2).map(word => word[0]).join("").toUpperCase();

  useEffect(() => {
    // Navigation may also come from the browser's Back and Forward controls.
    drawer.current?.close();
    if (focusContent.current) {
      document.getElementById("konten")?.focus({ preventScroll: true });
      focusContent.current = false;
    }
  }, [pathname]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 850px)");
    const onResize = (event: MediaQueryListEvent) => {
      if (event.matches && drawer.current?.open) {
        drawer.current.close();
        rail.current?.querySelector<HTMLAnchorElement>('a[aria-current="page"]')?.focus();
      }
    };
    desktop.addEventListener("change", onResize);
    return () => desktop.removeEventListener("change", onResize);
  }, []);

  function openDrawer(event: MouseEvent<HTMLButtonElement>) {
    // Some touch browsers don't focus buttons on tap. Give the dialog a return target.
    event.currentTarget.focus({ preventScroll: true });
    drawer.current?.showModal();
    drawer.current?.querySelector<HTMLAnchorElement>('a[aria-current="page"]')?.focus();
    setOpen(true);
  }

  function followLink(href: string) {
    focusContent.current = href !== pathname;
    drawer.current?.close();
  }

  function navigation(mobile: boolean) {
    return <>
      <div className="nc-rail-head">
        <Link href={home} className="nc-brand" onNavigate={mobile ? () => followLink(home) : undefined}><BrandMark size={36} /><span>{product}</span></Link>
        {mobile && <button type="button" className="nc-icon-btn" aria-label="Tutup navigasi" onClick={() => drawer.current?.close()}><Icon name="close" /></button>}
      </div>
      <p className="nc-org">{user.clinicName || "Ruang praktik"}</p>
      <nav className="nc-nav" aria-label="Navigasi admin">
        {groups.filter(group => !desk || group.title === "Ruang kerja").map(group => <div key={group.title} className="nc-nav-group">
          <p>{group.title}</p>
          {group.items.filter(([slug]) => visible(slug)).map(([slug,label]) => (
            <Link key={slug} href={"/admin/" + slug} aria-current={section?.slug === slug ? "page" : undefined} onNavigate={mobile ? () => followLink("/admin/" + slug) : undefined}>
              <Icon name={slug} /><span>{label}</span>
            </Link>
          ))}
        </div>)}
      </nav>
      <div className="nc-account">
        <div className="nc-avatar" aria-hidden="true">{initials}</div>
        <div className="nc-account-text"><strong>{user.name || "Pengguna"}</strong><span title={user.email || undefined}>{user.email}</span></div>
        <form action={logoutAction}><button className="nc-icon-btn" type="submit" title="Keluar" aria-label="Keluar"><Icon name="exit" size={18} /></button></form>
      </div>
    </>;
  }

  return <>
    <a className="nc-skip" href="#konten">Langsung ke konten</a>
    <aside className="nc-rail" ref={rail}>{navigation(false)}</aside>
    <header className="nc-topbar">
      <button type="button" className="nc-icon-btn nc-menu-button" aria-label="Buka navigasi" aria-haspopup="dialog" aria-expanded={isOpen} aria-controls="menu-admin" onClick={openDrawer}><Icon name="menu" /></button>
      <div className="nc-crumb"><span>{section?.group || "Ruang kerja"}</span><span aria-hidden="true">/</span><strong>{section?.label || product}</strong></div>
      <Link href="/" className="nc-portal-link" aria-label="Portal reservasi"><span>Portal<span className="nc-portal-detail"> reservasi</span></span><Icon name="open" size={15} /></Link>
    </header>
    <dialog ref={drawer} id="menu-admin" className="nc-drawer" aria-label="Menu admin" onClose={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
      <div className="nc-drawer-body">{navigation(true)}</div>
    </dialog>
  </>;
}
