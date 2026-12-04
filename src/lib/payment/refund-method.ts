import type { RefundMethod } from "@prisma/client";

export const refundMethodLabels = {
  CASH: "Tunai",
  BANK_TRANSFER: "Transfer bank",
  PAYMENT_GATEWAY: "Penyedia pembayaran",
} satisfies Record<RefundMethod, string>;

export function refundMethodLabel(method: RefundMethod | null) {
  return method === null ? "Metode belum tercatat" : refundMethodLabels[method];
}
