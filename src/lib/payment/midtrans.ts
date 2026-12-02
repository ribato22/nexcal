/**
 * NexCal — Midtrans Payment Plugin
 *
 * Implementasi PaymentProvider untuk Midtrans Snap API.
 * Gunakan konfigurasi organisasi, atau konfigurasi environment jika
 * organisasi belum menyimpan Server Key.
 *
 * Referensi: https://docs.midtrans.com/reference/create-transaction-token
 */

import type {
  PaymentProvider,
  CreateTransactionInput,
  CreateTransactionResult,
} from "./core";
import { getMidtransConfig } from "./midtrans-config";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const rupiah = /^\d{1,16}(?:\.0{1,2})?$/;
const signedNotification = z.object({
  order_id: z.string().max(50).regex(/^NEXCAL-[A-Za-z0-9_-]+$/),
  status_code: z.string().regex(/^\d{3}$/),
  gross_amount: z.string().regex(rupiah),
  signature_key: z.string().regex(/^[0-9a-fA-F]{128}$/),
  payment_type: z.string().optional(),
  transaction_id: z.string().optional(),
}).refine(data => data.payment_type !== "dana" || /^[A-Za-z0-9_-]{1,128}$/.test(data.transaction_id ?? ""));
type MidtransNotification = z.infer<typeof signedNotification>;

export function parseMidtransNotification(input: unknown): MidtransNotification | null {
  const result = signedNotification.safeParse(input);
  return result.success ? result.data : null;
}

type VerifiedNotification =
  | { status: "PAID"; amount: number; receivedAt: Date | null }
  | { status: "PENDING" | "FAILED" | "EXPIRED" | "DENIED_OR_CANCELLED" | "REVIEW" | "IGNORED" | "REJECTED" | "UNAVAILABLE" };

function orderIdForBooking(bookingId: string) {
  return `NEXCAL-${bookingId}`;
}

// Midtrans reports capture and settlement timestamps in WIB (UTC+7).
function receiptTime(timestamp: unknown): Date | null {
  if (typeof timestamp !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(timestamp)) return null;
  const wallTime = timestamp.replace(" ", "T");
  const date = new Date(wallTime + "Z");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== wallTime) return null;
  return new Date(wallTime + "+07:00");
}

function readVerifiedStatus(data: Record<string, unknown>, amount: number): VerifiedNotification {
  if (typeof data.transaction_status !== "string" || typeof data.status_code !== "string" ||
      !/^2\d\d$/.test(data.status_code)) return { status: "UNAVAILABLE" };
  const status = data.transaction_status.toLowerCase();
  switch (status) {
    case "settlement":
    case "capture": {
      const isCapture = status === "capture";
      if (data.fraud_status === "challenge") return { status: "PENDING" };
      if (data.fraud_status === undefined) {
        if (isCapture || typeof data.payment_type !== "string" || data.payment_type === "credit_card") {
          return { status: "UNAVAILABLE" };
        }
      } else if (data.fraud_status !== "accept") {
        return { status: "IGNORED" };
      }
      if (data.status_code !== "200") return { status: "UNAVAILABLE" };
      const timestamp = isCapture ? data.capture_time : data.settlement_time;
      if (timestamp === undefined) return { status: "PAID", amount, receivedAt: null };
      const receivedAt = receiptTime(timestamp);
      return receivedAt ? { status: "PAID", amount, receivedAt } : { status: "UNAVAILABLE" };
    }
    case "authorize":
    case "pending":
      return { status: "PENDING" };
    case "deny":
    case "cancel":
      return { status: "DENIED_OR_CANCELLED" };
    case "expire":
      return { status: "EXPIRED" };
    case "failure":
      return { status: "FAILED" };
    case "refund":
    case "partial_refund":
    case "chargeback":
    case "partial_chargeback":
    case "reversal":
      return { status: "REVIEW" };
    default:
      return { status: "IGNORED" };
  }
}

// ============================================================
// Provider
// ============================================================

export class MidtransProvider implements PaymentProvider {
  readonly name = "MIDTRANS";

  private organizationId?: string | null;

  constructor(organizationId?: string | null) {
    this.organizationId = organizationId;
  }

  /**
   * Membuat transaksi Snap dan mengembalikan token + redirect URL.
   *
   * Endpoint: POST /snap/v1/transactions
   * Auth: Basic (server_key:)
   */
  async createTransaction(
    input: CreateTransactionInput
  ): Promise<CreateTransactionResult> {
    try {
      const config = await getMidtransConfig(this.organizationId);
      if (!config) {
        console.warn("[Midtrans] Konfigurasi pembayaran belum tersedia atau tidak valid.");
        return {
          success: false,
          error: "Periksa kunci dan mode Midtrans di Pengaturan → Payment Gateway.",
        };
      }

      const payload = {
          ...(input.hold && { expiry: {
            // Snap expects a WIB wall-clock timestamp, independently of the clinic time zone.
            start_time: new Date(+input.hold.dueAt - input.hold.minutes * 60000 + 7 * 3600000)
              .toISOString().slice(0, 19).replace("T", " ") + " +0700",
            unit: "minutes", duration: input.hold.minutes,
          } }),
        transaction_details: {
          order_id: orderIdForBooking(input.bookingId),
          gross_amount: input.amount,
        },
        item_details: [
          {
            id: input.bookingId,
            price: input.amount,
            quantity: 1,
            name: input.serviceName.substring(0, 50), // Midtrans limit
          },
        ],
        customer_details: {
          first_name: input.customerName.substring(0, 20),
          phone: input.customerPhone,
        },
        callbacks: {
          finish: `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/booking/payment-status`,
        },
      };

      // Basic Auth: base64(serverKey + ":")
      const authString = Buffer.from(`${config.serverKey}:`).toString("base64");

      const response = await fetch(`${config.baseUrl}/snap/v1/transactions`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Basic ${authString}`,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        console.error("[Midtrans] Snap API error:", response.status);
        return {
          success: false,
          error: "Midtrans belum dapat membuat tautan pembayaran.",
        };
      }

      const data = (await response.json()) as {
        token: string;
        redirect_url: string;
      };

      return {
        success: true,
        paymentRefId: data.token,
        paymentUrl: data.redirect_url,
      };
    } catch {
      console.error("[Midtrans] Snap checkout unavailable.");
      return {
        success: false,
        error: "Midtrans belum dapat membuat tautan pembayaran.",
      };
    }
  }

  async verifyNotification(
    notification: MidtransNotification,
    bookingId: string,
    expectedAmount: number,
  ): Promise<VerifiedNotification> {
    const orderId = orderIdForBooking(bookingId);
    // Snap DANA requires its provider transaction ID. Other methods use the current status of the order.
    const isDana = notification.payment_type === "dana";
    const lookupId = isDana ? notification.transaction_id : orderId;
    if (!lookupId || notification.order_id !== orderId || !Number.isSafeInteger(expectedAmount) ||
        expectedAmount <= 0 || Number(notification.gross_amount) !== expectedAmount) {
      return { status: "REJECTED" };
    }

    try {
      const config = await getMidtransConfig(this.organizationId);
      if (!config) return { status: "UNAVAILABLE" };

      const signature = createHash("sha512")
        .update(orderId + notification.status_code + notification.gross_amount + config.signatureSecretKey)
        .digest();
      const supplied = Buffer.from(notification.signature_key, "hex");
      if (supplied.length !== signature.length || !timingSafeEqual(signature, supplied)) {
        return { status: "REJECTED" };
      }

      const authString = Buffer.from(`${config.serverKey}:`).toString("base64");
      const apiBase = config.isProduction
        ? "https://api.midtrans.com"
        : "https://api.sandbox.midtrans.com";

      const response = await fetch(`${apiBase}/v2/${encodeURIComponent(lookupId)}/status`, {
        headers: {
          Accept: "application/json", Authorization: `Basic ${authString}`,
          ...(isDana && { "transaction-source": "SNAP_API" }),
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return { status: "UNAVAILABLE" };

      const data = await response.json();
      if (!data || data.order_id !== orderId || data.currency !== "IDR" ||
          isDana !== (data.payment_type === "dana") || (isDana && data.transaction_id !== lookupId) ||
          typeof data.gross_amount !== "string" || !rupiah.test(data.gross_amount) ||
          Number(data.gross_amount) !== expectedAmount) {
        return { status: "UNAVAILABLE" };
      }
      return readVerifiedStatus(data, expectedAmount);
    } catch {
      return { status: "UNAVAILABLE" };
    }
  }
}
