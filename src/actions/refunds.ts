"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { PaymentActionError } from "@/lib/payment/receipts";
import { recordRefund, type RefundInput } from "@/lib/payment/refunds";

export async function recordRefundAction(input: RefundInput): Promise<{ success: boolean; error: string | null }> {
  try {
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Sesi tidak valid. Silakan masuk kembali." };
    await recordRefund(session.user.id, input);
    revalidatePath("/admin/reports");
    revalidatePath("/admin/dashboard");
    revalidatePath("/admin/bookings");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: error instanceof PaymentActionError ? error.message : "Pengembalian belum dapat dicatat. Silakan coba lagi." };
  }
}
