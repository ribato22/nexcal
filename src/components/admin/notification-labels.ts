export function notificationLabel(kind: string) {
  switch (kind) {
    case "reminder": return "Pengingat kunjungan";
    case "confirmed": return "Konfirmasi reservasi";
    case "cancelled": return "Pembatalan reservasi";
    case "rescheduled": return "Perubahan jadwal";
    default: return "Reservasi masuk";
  }
}

export const eventLabels = {
  claim: "mulai menangani",
  release: "menyerahkan ke antrean",
  takeover: "mengambil alih",
};
