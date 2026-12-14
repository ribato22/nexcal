import { randomUUID } from "node:crypto";
import { format } from "date-fns";
import { prisma } from "../../src/lib/prisma";
import { expireDepositHolds } from "../../src/lib/payment/deposit-hold";
import { closeExpiredDeposit } from "../../src/lib/payment/overpayment";
import { recordMidtransPayment } from "../../src/lib/payment/receipts";
import { readRefundBalance, recordRefund } from "../../src/lib/payment/refunds";

async function seed() {
  const owner = await prisma.user.create({ data: {
    name: "Pemilik Simulasi", role: "OWNER", email: "owner@example.invalid", hashedPassword: "unused",
    organization: { create: { slug: "drill", name: "Simulasi" } },
    serviceTypes: { create: { name: "Konsultasi", duration: 30, price: 350000 } },
  }, include: { serviceTypes: true } });
  for (const dpAmount of [175000, 0]) {
    const startTime = new Date(Date.now() + (dpAmount ? 1 : 2) * 86400000);
    const { id } = await prisma.booking.create({ data: {
      id: dpAmount ? "expired-dp" : "expired-full", userId: owner.id, serviceTypeId: owner.serviceTypes[0].id,
      date: startTime, startTime, endTime: new Date(+startTime + 1800000),
      patientName: "Pasien Simulasi", patientPhone: "000", paymentGateway: "MIDTRANS",
      paymentDueAt: new Date(Date.now() - 60000), totalPrice: 350000, dpAmount,
    } });
    await expireDepositHolds(prisma, { userId: owner.id });
    await recordMidtransPayment(id, dpAmount || 350000, new Date());
    const receipt = await prisma.paymentReceipt.findUniqueOrThrow({
      where: { bookingId_source: { bookingId: id, source: "MIDTRANS" } },
    });
    // Two transfers for the full price still belong to one receipt.
    for (const amount of dpAmount ? [175000] : [100000, 250000]) {
      await recordRefund(owner.id, {
        requestId: randomUUID(), receiptId: receipt.id, balanceToken: (await readRefundBalance(prisma, id)).balanceToken,
        amount, method: "BANK_TRANSFER", reason: "Reservasi kedaluwarsa", refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
      });
    }
    await closeExpiredDeposit(id, owner.id, "Bukti transfer sesuai mutasi.");
  }
}

seed().finally(() => prisma.$disconnect());
