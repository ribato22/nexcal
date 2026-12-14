import { addDays, addWeeks, differenceInCalendarDays, format, parseISO } from "date-fns";

export const MAX_SERIES_WEEKS = 12;

export function seriesDefaults(source: Date, now = new Date()) {
  const elapsed = differenceInCalendarDays(now, source);
  const next = addWeeks(source, Math.max(1, Math.floor(elapsed / 7) + 1));
  return {
    earliest: format(addDays(elapsed >= 0 ? now : source, 1), "yyyy-MM-dd"),
    firstDate: format(next, "yyyy-MM-dd"),
  };
}

export function weeklyDates(firstDate: string, count: number) {
  const start = parseISO(firstDate);
  return Array.from({ length: count }, (_, week) => addWeeks(start, week));
}
