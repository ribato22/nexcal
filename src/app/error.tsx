"use client";

import { useEffect } from "react";
import { SystemState } from "@/components/system-state";

export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error("[RootError]", error); }, [error]);
  return <SystemState title="Halaman gagal dimuat" retry={reset} href="/" link="Kembali ke beranda">Coba muat kembali halaman ini atau buka beranda.</SystemState>;
}
