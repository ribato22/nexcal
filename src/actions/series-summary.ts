"use server";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getDeskBookingFilter } from "@/lib/rbac";
import { totalReceived } from "@/lib/payment/receipts";

const visitFields = {
  userId: true, user: { select: { name: true } },
  serviceType: { select: { name: true, userId: true } },
  patientName: true, patientPhone: true, startTime: true, status: true,
  rescheduleCount: true, paymentStatus: true, totalPrice: true,
  receipts: { select: { amount: true, refunds: { select: { amount: true } } } },
  seriesChanges: {
    where: { action: "MOVE" }, orderBy: [{ agreedAt: "desc" }, { id: "desc" }], take: 1,
    select: { fromStart: true, toStart: true },
  },
} satisfies Prisma.BookingSelect;

// Read a single series, including cancelled visits outside the current table filters.
// Do not follow nested series or merge unrelated visits by patient name.
export async function getSeriesSummary(sourceId: string) {
  if (typeof sourceId !== "string" || !sourceId || sourceId.length > 128) return null;
  const scope = await getDeskBookingFilter();
  if (!scope) return null;
  const source = await prisma.$transaction(tx => tx.booking.findFirst({
    where: { ...scope, id: sourceId, seriesVisits: { some: scope, every: scope } },
    select: {
      ...visitFields,
      user: { select: { name: true, organization: { select: { name: true } } } },
      seriesVisits: { where: scope, orderBy: [{ startTime: "asc" }, { id: "asc" }], select: visitFields },
    },
  }), { isolationLevel: "RepeatableRead" });
  if (!source?.user.organization) return null;
  const visits = [source, ...source.seriesVisits];
  if (visits.some(v => v.patientName !== source.patientName || v.patientPhone !== source.patientPhone ||
    v.userId !== v.serviceType.userId)) return null;

  return {
    clinic: source.user.organization.name,
    patient: source.patientName,
    visits: visits.map(v => {
      const move = v.seriesChanges[0];
      return {
        provider: v.user.name, service: v.serviceType.name, startTime: v.startTime, status: v.status,
        moved: v.rescheduleCount > 0,
        previousStart: move?.toStart?.getTime() === v.startTime.getTime() ? move.fromStart : null,
        paymentStatus: v.paymentStatus, price: v.totalPrice,
        netReceived: totalReceived(v.receipts) - totalReceived(v.receipts.flatMap(r => r.refunds)),
      };
    }),
  };
}
