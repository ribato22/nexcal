import { subHours } from "date-fns";

export function reminderScheduledFor(startTime: Date) {
  return subHours(startTime, 24);
}
