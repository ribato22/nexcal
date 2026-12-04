export const cashRupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });

export function describeCashVariance(amount: bigint) {
  if (amount < 0) return `Kurang ${cashRupiah.format(-amount)}`;
  if (amount > 0) return `Lebih ${cashRupiah.format(amount)}`;
  return `Sesuai (${cashRupiah.format(0)})`;
}
