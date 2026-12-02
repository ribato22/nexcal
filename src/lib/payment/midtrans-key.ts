export function midtransKeyError(value: string, role: "server" | "client", isProduction: boolean): string | null {
  const key = value.trim();
  if (!key) return null;

  const prefix = `${isProduction ? "" : "SB-"}Mid-${role}-`;
  const label = role === "server" ? "Server Key" : "Client Key";
  if (!key.startsWith(prefix)) {
    const mode = isProduction ? "Produksi" : "Sandbox";
    return `Gunakan ${label} dari mode ${mode} dengan awalan ${prefix}.`;
  }
  if (key.length === prefix.length || /\s/.test(key)) {
    return `Salin ${label} lengkap tanpa spasi di dalam kunci.`;
  }
  return null;
}

export const signatureModeError = "Untuk mengganti mode, masukkan Signature Secret Key dari mode tujuan atau hapus kunci tersimpan.";

export function midtransSignatureInputError(value: string, remove: boolean): string | null {
  const key = value.trim();
  if (key && remove) return "Batalkan pilihan hapus jika ingin mengganti Signature Secret Key.";
  if (/\s/.test(key)) return "Salin Signature Secret Key tanpa spasi di dalam kunci.";
  return null;
}
