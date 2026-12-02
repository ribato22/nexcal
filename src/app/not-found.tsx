import { SystemState } from "@/components/system-state";

export default function NotFound() {
  return <SystemState code="404" title="Halaman tidak ditemukan" href="/" link="Kembali ke beranda">Periksa kembali alamat halaman atau buka beranda untuk memilih layanan.</SystemState>;
}
