"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { PaymentActionError } from "@/lib/payment/receipts";
import { readRecordedRefund, recordRefund, RefundBalanceChanged, type RefundInput, type RefundLookup, type RefundLookupResult } from "@/lib/payment/refunds";

export async function readRecordedRefundAction(input: RefundLookup): Promise<RefundLookupResult> {
  try {
    const session = await auth();
    if (!session?.user?.id) return { state: "unavailable" };
    return await readRecordedRefund(session.user.id, input);
  } catch {
    return { state: "unavailable" };
  }
}

export async function recordRefundAction(input: RefundInput): Promise<{ success: boolean; error: string | null; conflict?: boolean }> {
  try {
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Sesi tidak valid. Silakan masuk kembali." };
    await recordRefund(session.user.id, input);
  } catch (error) {
    if (error instanceof PaymentActionError) return { success: false, error: error.message, conflict: error instanceof RefundBalanceChanged };
    throw new Error("Konfirmasi pencatatan pengembalian belum tersedia.");
  }
  try {
    revalidatePath("/admin/reports");
    revalidatePath("/admin/dashboard");
    revalidatePath("/admin/bookings");
  } catch {
    console.warn("[Refund] Revalidation failed after the ledger entry committed.");
  }
  return { success: true, error: null };
}
