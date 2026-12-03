/**
 * NexCal — Payment Provider Interface & Factory
 *
 * Gateway-agnostic architecture. Setiap payment gateway (Midtrans, Xendit,
 * Stripe, dll) mengimplementasikan interface `PaymentProvider`.
 * Factory `getPaymentProvider()` mengembalikan instance yang tepat
 * berdasarkan nama gateway.
 *
 * Config diambil dari database (Organization) per-tenant, dengan
 * fallback ke environment variables.
 */

import { MidtransProvider } from "./midtrans";
import { getMidtransConfig, type MidtransConfig } from "./midtrans-config";
export { calculatePaymentAmount } from "./amount";

// ============================================================
// Interface
// ============================================================

/**
 * Data yang dibutuhkan untuk membuat transaksi pembayaran.
 */
export interface CreateTransactionInput {
  /** ID booking (digunakan sebagai order_id di gateway) */
  bookingId: string;
  /** Jumlah yang harus dibayar (Rupiah integer, bukan float) */
  amount: number;
  /** Nama pelanggan */
  customerName: string;
  /** Nomor telepon pelanggan */
  customerPhone: string;
  /** Nama layanan (untuk deskripsi item di gateway) */
  serviceName: string;
  /** Nama klinik/bisnis (untuk branding di halaman pembayaran) */
  merchantName?: string;
  hold?: { minutes: number; dueAt: Date };
}

/**
 * Hasil dari pembuatan transaksi.
 */
export interface CreateTransactionResult {
  /** Berhasil atau tidak */
  success: boolean;
  /** Referensi checkout dari gateway (token Snap untuk Midtrans) */
  paymentRefId?: string;
  /** URL redirect ke halaman pembayaran gateway */
  paymentUrl?: string;
  /** Pesan error jika gagal */
  error?: string;
}

/**
 * Interface standard yang harus diimplementasikan oleh setiap payment plugin.
 */
export interface PaymentProvider {
  /** Nama gateway (e.g., 'MIDTRANS', 'XENDIT') */
  readonly name: string;

  /**
   * Membuat transaksi pembayaran baru di gateway.
   * Mengembalikan token dan URL redirect untuk pelanggan.
   */
  createTransaction(
    input: CreateTransactionInput
  ): Promise<CreateTransactionResult>;
}

// ============================================================
// Factory
// ============================================================

/**
 * Mendapatkan instance PaymentProvider berdasarkan nama gateway.
 * Gateway yang didukung: MIDTRANS (lebih banyak segera hadir).
 *
 * @param gatewayName — Nama gateway (default: env DEFAULT_PAYMENT_GATEWAY)
 * @throws Error jika gateway tidak didukung
 */
export function getPaymentProvider(
  organizationId?: string | null,
  gatewayName?: string,
  config?: MidtransConfig,
): PaymentProvider {
  const name = (
    gatewayName || process.env.DEFAULT_PAYMENT_GATEWAY || "MIDTRANS"
  ).toUpperCase();

  switch (name) {
    case "MIDTRANS":
      return new MidtransProvider(organizationId, config);

    // Future plugins:
    // case "XENDIT":
    //   const { XenditProvider } = require("./xendit");
    //   return new XenditProvider(organizationId);

    default:
      throw new Error(
        `Payment gateway "${name}" tidak didukung. ` +
        `Atur gateway di Pengaturan → Payment Gateway (didukung: MIDTRANS).`
      );
  }
}

/**
 * Cek apakah payment gateway sudah dikonfigurasi.
 * Berguna untuk menentukan apakah fitur pembayaran diaktifkan.
 */
export async function isPaymentEnabled(organizationId?: string | null): Promise<boolean> {
  return Boolean(await getMidtransConfig(organizationId));
}
