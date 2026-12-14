import { randomUUID } from "node:crypto";
import { format } from "date-fns";
import { prisma } from "../../src/lib/prisma";
import { recordCashBalance, recordMidtransPayment } from "../../src/lib/payment/receipts";
import { readRefundBalance, recordRefund } from "../../src/lib/payment/refunds";
import { closeOverpayment } from "../../src/lib/payment/overpayment";

// Use the application transactions so the drill starts with an actual owner review.
async function seed() {
  const online = process.argv.includes("--full") ? 350000 : 175000;
  const owner = await prisma.user.create({ data: {
    id: "drill-owner", name: "Pemilik Simulasi", role: "OWNER", email: "owner@example.invalid",
    hashedPassword: "unused", organization: { create: { slug: "drill", name: "Simulasi" } },
    serviceTypes: { create: { name: "Konsultasi", duration: 30, price: 350000, dpPercentage: 50 } },
  }, include: { serviceTypes: true } });
  const now = new Date();
  const { id } = await prisma.booking.create({ data: {
    id: "late-deposit", userId: owner.id, serviceTypeId: owner.serviceTypes[0].id,
    date: now, startTime: now, endTime: new Date(+now + 1800000), status: "COMPLETED",
    patientName: "Pasien Simulasi", patientPhone: "000", paymentGateway: "MIDTRANS",
    totalPrice: 350000, dpAmount: online,
  } });
  await recordCashBalance(id, owner.id, 350000, "CASH");
  await recordMidtransPayment(id, online, new Date());
  const receipt = await prisma.paymentReceipt.findUniqueOrThrow({
    where: { bookingId_source: { bookingId: id, source: "MANUAL" } },
  });
  await recordRefund(owner.id, {
    requestId: randomUUID(), receiptId: receipt.id, balanceToken: (await readRefundBalance(prisma, id)).balanceToken,
    amount: online, method: "BANK_TRANSFER", reason: "Pengembalian kelebihan pembayaran",
    refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
  });
  await closeOverpayment(id, owner.id, "Bukti transfer cocok dengan mutasi bank.");
}

seed().finally(() => prisma.$disconnect());
