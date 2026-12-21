function compact(phone: string) {
  return phone.trim().replace(/[\s-]/g, "");
}

// These are suggestions for the patient only. Neither is safe to dispatch
// until the patient supplies a country prefix and submits the corrected form.
export function ambiguousPhoneChoices(phone: string) {
  const digits = compact(phone);
  if (!/^8\d{7,11}$/.test(digits)) return null;
  return { indonesia: "+62" + digits, international: "+" + digits };
}

/** MultiWA expects country-code digits. Bare 8… may be e.g. Japan's 81 without a plus. */
export function normalizeReminderPhone(phone: string): string | null {
  const value = compact(phone);
  if (/^\+[1-9]\d{7,14}$/.test(value)) return value.slice(1);
  if (/^628\d{7,11}$/.test(value)) return value;
  if (/^08\d{7,11}$/.test(value)) return "62" + value.slice(1);
  return null;
}
