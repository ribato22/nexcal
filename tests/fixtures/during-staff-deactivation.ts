import type { Prisma, PrismaClient } from "@prisma/client";

/** Commit deactivation only once the concurrent action is waiting for this transaction. */
export async function duringStaffDeactivation<T>(db: PrismaClient, staffId: string, action: () => Promise<T>) {
  return duringLockedChange(db, tx => tx.user.update({ where: { id: staffId }, data: { deactivatedAt: new Date() } }), action);
}

/** Start the staff action before the change commits, and wait until its query reaches the locked row. */
export async function duringLockedChange<T>(db: PrismaClient, change: (tx: Prisma.TransactionClient) => Promise<unknown>, action: () => Promise<T>) {
  const { inFlight } = await db.$transaction(async tx => {
    await change(tx);
    const inFlight = Promise.allSettled([action()]);
    for (let attempt = 0; attempt < 100; attempt++) {
      // A pool may open the blocked connection after the first poll. pg_stat_activity
      // can retain the transaction's old snapshot, while pg_locks reports live waiters.
      const [{ waiting }] = await tx.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS(SELECT 1 FROM pg_locks WHERE NOT granted AND pid IS NOT NULL
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
      if (waiting) return { inFlight };
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error("The staff action did not wait for the row lock");
  });
  const [result] = await inFlight;
  if (result.status === "rejected") throw result.reason;
  return result.value;
}
