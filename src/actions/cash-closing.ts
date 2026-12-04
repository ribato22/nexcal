"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { reviewDailyCashClosing, saveDailyCashClosing, type CashClosingInput, type CashClosingReviewInput } from "@/lib/payment/cash-closing";
import { PaymentActionError } from "@/lib/payment/receipts";

async function updateClosing(write: (actorId: string) => Promise<void>): Promise<{ success: boolean; error: string | null }> {
  try {
    const id = (await auth())?.user?.id;
    if (!id) return { success: false, error: "Sesi tidak valid. Silakan masuk kembali." };
    await write(id);
  } catch (error) {
    if (error instanceof PaymentActionError) return { success: false, error: error.message };
    return { success: false, error: "Penyimpanan belum terkonfirmasi. Muat ulang untuk memeriksa hasil tutup kas." };
  }
  try {
    revalidatePath("/admin/reports");
  } catch {
    console.warn("[Cash closing] Report refresh failed after saving.");
  }
  return { success: true, error: null };
}

export async function saveDailyCashClosingAction(input: CashClosingInput) {
  return updateClosing(id => saveDailyCashClosing(id, input));
}

export async function reviewDailyCashClosingAction(input: CashClosingReviewInput) {
  return updateClosing(id => reviewDailyCashClosing(id, input));
}
