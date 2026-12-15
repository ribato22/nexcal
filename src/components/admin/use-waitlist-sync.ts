"use client";

import type { readWaitlist } from "@/actions/waitlist";
import { useDeskSync } from "./use-desk-sync";

export type Queue = NonNullable<Awaited<ReturnType<typeof readWaitlist>>>;

export function useWaitlistSync(initial: Queue, refreshing: boolean) {
  return useDeskSync(initial, refreshing, initial.past ? null : "/api/admin/waitlist?page=" + initial.page);
}
