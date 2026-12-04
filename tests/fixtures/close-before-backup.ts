import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { format } from "date-fns";
import { prisma } from "../../src/lib/prisma";
import { readDailyCashClosing, reviewDailyCashClosing, saveDailyCashClosing } from "../../src/lib/payment/cash-closing";

// Run against the source database in its own process. The restore test logs into the target.
async function seedClosing() {
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: "owner" } });
  const receipt = await prisma.paymentReceipt.findUniqueOrThrow({
    where: { bookingId_source: { bookingId: "paid-booking", source: "MANUAL" } },
  });
  assert.ok(receipt.receivedAt);
  const period = format(receipt.receivedAt, "yyyy-MM-dd");
  const scope = { currentUserId: owner.id, organizationId: owner.organizationId, role: "OWNER" as const,
    userFilter: { userId: { in: ["owner", "provider", "colleague"] } } };
  const read = () => prisma.$transaction(tx => readDailyCashClosing(tx, scope, period, new Date()));
  const before = await read();
  assert.ok(before);
  await saveDailyCashClosing(owner.id, { period, dayToken: before.dayToken,
    opening: "50000", counted: "220000", note: "Serah terima kas simulasi" });
  await prisma.paymentRefund.create({ data: { id: randomUUID(), receiptId: receipt.id, amount: 175000,
    method: "CASH", refundedAt: receipt.receivedAt, reason: "Pembatalan simulasi", recordedById: owner.id, recordedByName: owner.name } });
  const after = await read();
  assert.equal(after?.saved?.variance, "-5000");
  assert.equal(after.saved.needsReview, true);
  assert.ok(after.inspection);
  await reviewDailyCashClosing(owner.id, { period, requestId: randomUUID(),
    reviewToken: after.inspection.reviewToken, note: "Bukti pengembalian sudah diperiksa." });
}

seedClosing().finally(() => prisma.$disconnect());
