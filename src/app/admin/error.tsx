"use client";

import { useEffect } from "react";
import { SystemState } from "@/components/system-state";

export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error("[AdminError]", error); }, [error]);
  return <SystemState embedded title="Halaman gagal dimuat" retry={reset} href="/admin/dashboard" link="Kembali ke dashboard" code={error.digest}>Coba muat kembali halaman ini untuk melanjutkan pekerjaan.</SystemState>;
}
