import { prisma } from "../prisma";
import { expireDepositHolds } from "./deposit-hold";

const runtime = globalThis as typeof globalThis & { nexcalExpiryStarted?: boolean };

export function startDepositExpiryWorker() {
  if (runtime.nexcalExpiryStarted) return;
  runtime.nexcalExpiryStarted = true;
  async function sweep() {
    try { await expireDepositHolds(prisma, {}); }
    catch { console.error("[Booking] Could not release expired payment holds."); }
    setTimeout(sweep, 60000).unref();
  }
  void sweep();
}
