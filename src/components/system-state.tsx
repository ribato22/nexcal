import Link from "next/link";
import { BrandMark } from "./brand-mark";

export function SystemState({ title, children, code, retry, href, link, embedded = false }: {
  title: string; children: React.ReactNode; code?: string; retry?: () => void; href?: string; link?: string; embedded?: boolean;
}) {
  return <section className={embedded ? "nc-system nc-system-inline" : "nc-system"} aria-label={title}>
    <div className="nc-system-paper">
      <BrandMark size={42} />
      {code && <p className="nc-system-code">{code}</p>}
      <h1>{title}</h1><p className="nc-system-copy">{children}</p>
      <div className="nc-system-actions">
        {retry && <button type="button" className="nc-btn" onClick={retry}>Coba lagi</button>}
        {href && link && <Link href={href} className={retry ? "nc-system-link" : "nc-btn"}>{link}</Link>}
      </div>
    </div>
  </section>;
}

export function LoadingState({ embedded = false }: { embedded?: boolean }) {
  return <div className={embedded ? "nc-system nc-system-inline" : "nc-system"} role="status">
    <div className="nc-system-load"><BrandMark size={38} /><span>Memuat halaman…</span></div>
  </div>;
}
