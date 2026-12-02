import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";

export function PatientHeader({ clinic }: { clinic?: string | null }) {
  return (
    <header className="pt-header">
      <div className="pt-frame pt-header-inner">
        <div className="pt-identity"><Link href="/" className="pt-brand" aria-label="Kembali ke halaman reservasi">
          <BrandMark size={32} />
          <span>{process.env.NEXT_PUBLIC_APP_NAME || "NexCal"}</span>
        </Link>
        {clinic && <span className="pt-clinic">{clinic}</span>}</div>
        <Link href="/login" className="pt-login">Masuk staf <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 12 12 4M5 4h7v7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></Link>
      </div>
    </header>
  );
}

export function DetailLine({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="pt-detail"><dt>{label}</dt><dd>{children}</dd></div>;
}
