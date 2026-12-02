/** MultiWA expects country-code digits. Only unprefixed Indonesian mobile numbers have a default country. */
export function normalizeReminderPhone(phone: string): string | null {
  const value = phone.trim().replace(/[\s-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(value)) return value.slice(1);
  if (/^628\d{7,11}$/.test(value)) return value;
  if (/^0?8\d{7,11}$/.test(value)) return "62" + value.replace(/^0/, "");
  return null;
}
