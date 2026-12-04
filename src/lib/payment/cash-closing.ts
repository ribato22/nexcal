import { createHash } from "node:crypto";
import { Prisma, type DailyCashClosing } from "@prisma/client";
import { addMonths, format, isValid, parseISO } from "date-fns";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { toDatabaseDate } from "@/lib/booking-date";
import type { DataScope } from "@/lib/rbac";
import { PaymentActionError } from "./receipts";
import { closingLedgers, addedClosingEntries, type DayLedger } from "./closing-ledger";

type Clinic = Pick<DataScope, "organizationId" | "currentUserId">;

export interface CashClosingView {
  dayToken: string;
  saved: null | {
    opening: string; counted: string; expected: string; variance: string; cashIn: string; cashOut: string;
    closedAt: string; closedByName: string; note: string; needsReview: boolean;
  };
  inspection: null | {
    reviewToken: string; legacyBaseline: boolean; cashChange: string;
    entries: Awaited<ReturnType<typeof addedClosingEntries>>;
    reviews: { id: string; reviewedAt: string; reviewedByName: string; note: string }[];
  };
}

function validClosingDay(period: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(period) || period.startsWith("0000")) return false;
  const date = parseISO(period);
  return isValid(date) && format(date, "yyyy-MM-dd") === period && period <= format(new Date(), "yyyy-MM-dd");
}

const rupiah = z.string().regex(/^\d{1,15}$/, "Masukkan nominal rupiah utuh, paling banyak 15 digit.");
const closingInput = z.object({
  period: z.string().refine(validClosingDay, "Pilih tanggal laporan yang valid hingga hari ini."),
  opening: rupiah, counted: rupiah,
  note: z.string().trim().max(500, "Catatan paling banyak 500 karakter."),
  dayToken: z.string().regex(/^[a-f0-9]{64}$/, "Muat ulang laporan sebelum menyimpan tutup kas."),
});
export type CashClosingInput = z.infer<typeof closingInput>;

function digest(values: (string | number)[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

// This is the original v2.16 token. It remains readable for closings without member IDs.
function clinicLedgerToken(clinic: Clinic, period: string, totals: DayLedger) {
  return digest([clinic.organizationId ? "org" : "solo", clinic.organizationId ?? clinic.currentUserId, period,
    totals.count, Number(totals.total), totals.refundCount, Number(totals.refundTotal), Number(totals.cashIn),
    Number(totals.cashOut), Number(totals.unknownReceipts), Number(totals.unknownRefunds)]);
}

function closingKey(clinic: Clinic, period: string): Prisma.DailyCashClosingWhereUniqueInput {
  const date = new Date(period);
  return clinic.organizationId
    ? { organizationId_period: { organizationId: clinic.organizationId, period: date } }
    : { soloOwnerId_period: { soloOwnerId: clinic.currentUserId, period: date } };
}

function savedView(row: DailyCashClosing, needsReview: boolean): NonNullable<CashClosingView["saved"]> {
  const expected = row.opening + row.cashIn - row.cashOut;
  return {
    opening: row.opening.toString(), counted: row.counted.toString(), expected: expected.toString(),
    variance: (row.counted - expected).toString(), cashIn: row.cashIn.toString(), cashOut: row.cashOut.toString(),
    closedAt: row.closedAt.toISOString(), closedByName: row.closedByName, note: row.note, needsReview,
  };
}

async function isCurrentOwner(tx: Prisma.TransactionClient, scope: DataScope) {
  if (scope.role !== "OWNER") return false;
  // The scope was prepared before the report transaction. Confirm the same owner and clinic in this snapshot.
  const owner = await tx.user.findFirst({ where: {
    id: scope.currentUserId, organizationId: scope.organizationId, role: "OWNER", deactivatedAt: null,
  }, select: { id: true } });
  return Boolean(owner);
}

function reviewStatus(clinic: Clinic, current: DayLedger, row: Pick<DailyCashClosing, "membershipToken" | "ledgerToken">,
  lastReview?: { membershipToken: string } | null): "needs-review" | "reviewed" | "closed" {
  const baseline = lastReview?.membershipToken ?? row.membershipToken;
  const changed = baseline ? baseline !== current.membershipToken : row.ledgerToken !== clinicLedgerToken(clinic, current.period, current);
  return changed ? "needs-review" : lastReview ? "reviewed" : "closed";
}

function makeReviewToken(actorId: string, closingId: string, lastReviewId: string | undefined, current: DayLedger) {
  return digest([actorId, closingId, lastReviewId ?? "", current.membershipToken]);
}

export async function readMonthlyClosingHistory(tx: Prisma.TransactionClient, scope: DataScope, monthStart: Date, asOf: Date) {
  if (!(await isCurrentOwner(tx, scope))) return null;
  const clinic = scope.organizationId ? { organizationId: scope.organizationId } : { soloOwnerId: scope.currentUserId };
  const rows = await tx.dailyCashClosing.findMany({
    where: { ...clinic, period: { gte: toDatabaseDate(monthStart), lt: toDatabaseDate(addMonths(monthStart, 1)) } },
    select: { period: true, closedByName: true, opening: true, cashIn: true, cashOut: true, counted: true, ledgerToken: true, membershipToken: true,
      reviews: { orderBy: { revision: "desc" }, take: 1, select: { membershipToken: true } } },
    orderBy: { period: "desc" },
  });
  const periods = rows.map(row => row.period.toISOString().slice(0, 10));
  const ledgers = await closingLedgers(tx, scope, periods, asOf);
  return rows.map((row, i) => ({
    period: periods[i], closedByName: row.closedByName, status: reviewStatus(scope, ledgers.get(periods[i])!, row, row.reviews[0]),
    variance: (row.counted - (row.opening + row.cashIn - row.cashOut)).toString(),
  }));
}

export async function readDailyCashClosing(tx: Prisma.TransactionClient, scope: DataScope, period: string, asOf: Date): Promise<CashClosingView | null> {
  if (!validClosingDay(period) || !(await isCurrentOwner(tx, scope))) return null;
  const row = await tx.dailyCashClosing.findUnique({ where: closingKey(scope, period),
    include: { reviews: { orderBy: { revision: "desc" }, select: { id: true, reviewedAt: true, reviewedByName: true, note: true } } } });
  const current = (await closingLedgers(tx, scope, [period], asOf)).get(period)!;
  const dayToken = digest([scope.currentUserId, clinicLedgerToken(scope, period, current), current.membershipToken]);
  if (!row) return { dayToken, saved: null, inspection: null };
  const previous = row.reviews[0] && await tx.dailyCashClosingReview.findUniqueOrThrow({ where: { id: row.reviews[0].id },
    select: { membershipToken: true, entryKeys: true, cashNet: true } });
  const needsReview = reviewStatus(scope, current, row, previous) === "needs-review";
  const legacyBaseline = !previous && row.membershipToken === null;
  const entries = needsReview && !legacyBaseline ? await addedClosingEntries(tx, scope, period, asOf, previous?.entryKeys ?? row.entryKeys) : [];
  return { dayToken, saved: savedView(row, needsReview), inspection: {
    reviewToken: makeReviewToken(scope.currentUserId, row.id, row.reviews[0]?.id, current), legacyBaseline, entries,
    cashChange: (current.cashIn - current.cashOut - (previous?.cashNet ?? row.cashIn - row.cashOut)).toString(),
    reviews: row.reviews.map(review => ({ ...review, reviewedAt: review.reviewedAt.toISOString() })),
  } };
}

// The role cannot be revoked between authorizing and committing a closing or its review.
async function activeOwner(tx: Prisma.TransactionClient, actorId: string) {
  const [owner] = await tx.$queryRaw<{ organizationId: string | null; name: string }[]>`
    SELECT organization_id AS "organizationId", name FROM users
    WHERE id = ${actorId} AND role = 'OWNER' AND deactivated_at IS NULL FOR SHARE`;
  if (!owner) throw new PaymentActionError("Tutup kas hanya tersedia untuk pemilik klinik aktif.");
  return { ...owner, currentUserId: actorId };
}

// Concurrent submissions can both read the old version. The unique constraints select
// one winner; retries see that committed result in a new transaction snapshot.
async function writeClosing(operation: (tx: Prisma.TransactionClient) => Promise<void>) {
  for (let attempt = 1; ; attempt++) {
    try {
      await prisma.$transaction(operation, { isolationLevel: "RepeatableRead" });
      return;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code) && attempt < 3) continue;
      throw error;
    }
  }
}

export async function saveDailyCashClosing(actorId: string, input: CashClosingInput): Promise<void> {
  const parsed = closingInput.safeParse(input);
  if (!parsed.success) throw new PaymentActionError(parsed.error.issues[0].message);
  const { period, dayToken, note } = parsed.data;
  const opening = BigInt(parsed.data.opening);
  const counted = BigInt(parsed.data.counted);

  await writeClosing(async tx => {
    const owner = await activeOwner(tx, actorId);
    const { organizationId } = owner;
    const existing = await tx.dailyCashClosing.findUnique({ where: closingKey(owner, period) });
    if (existing) {
      const original = [actorId, existing.ledgerToken];
      if (existing.membershipToken) original.push(existing.membershipToken);
      if (existing.closedById === actorId && existing.opening === opening && existing.counted === counted &&
          existing.note === note && dayToken === digest(original)) return;
      throw new PaymentActionError("Kas pada tanggal ini sudah ditutup. Muat ulang untuk melihat hasil yang tersimpan.");
    }
    const current = (await closingLedgers(tx, owner, [period], new Date(), true)).get(period)!;
    const { cashIn, cashOut, membershipToken, entryKeys } = current;
    if (current.unknownReceipts || current.unknownRefunds) throw new PaymentActionError("Ada transaksi dengan metode belum tercatat. Periksa bukti kas terlebih dahulu.");
    if (![cashIn, cashOut, current.total, current.refundTotal].every(n => Number.isSafeInteger(Number(n)))) {
      throw new PaymentActionError("Total laporan melebihi batas perhitungan kas.");
    }
    const ledgerToken = clinicLedgerToken(owner, period, current);
    if (dayToken !== digest([actorId, ledgerToken, membershipToken])) {
      throw new PaymentActionError("Laporan kas berubah. Muat ulang dan cocokkan kembali sebelum menyimpan.");
    }
    await tx.dailyCashClosing.create({ data: {
      organizationId, soloOwnerId: organizationId ? null : actorId, period: new Date(period),
      closedById: actorId, closedByName: owner.name, opening, counted, cashIn, cashOut, ledgerToken, membershipToken, entryKeys, note,
    } });
  });
}

const reviewInput = closingInput.pick({ period: true }).extend({
  requestId: z.uuid("Kode pemeriksaan tidak valid."),
  reviewToken: z.string().regex(/^[a-f0-9]{64}$/, "Muat ulang laporan sebelum menandai pemeriksaan."),
  note: z.string().trim().min(1, "Isi catatan pemeriksaan.").max(500, "Catatan paling banyak 500 karakter."),
});
export type CashClosingReviewInput = z.infer<typeof reviewInput>;

export async function reviewDailyCashClosing(actorId: string, input: CashClosingReviewInput): Promise<void> {
  const parsed = reviewInput.safeParse(input);
  if (!parsed.success) throw new PaymentActionError(parsed.error.issues[0].message);
  const { period, reviewToken, requestId, note } = parsed.data;
  await writeClosing(async tx => {
    const owner = await activeOwner(tx, actorId);
    const row = await tx.dailyCashClosing.findUnique({ where: closingKey(owner, period),
      select: { id: true, ledgerToken: true, membershipToken: true,
        reviews: { orderBy: { revision: "desc" }, take: 1, select: { id: true, revision: true, membershipToken: true } } } });
    if (!row) throw new PaymentActionError("Tutup kas tidak ditemukan.");
    const prior = await tx.dailyCashClosingReview.findUnique({ where: { id: requestId },
      select: { closingId: true, reviewedById: true, reviewToken: true, note: true } });
    if (prior) {
      if (prior.closingId === row.id && prior.reviewedById === actorId && prior.reviewToken === reviewToken && prior.note === note) return;
      throw new PaymentActionError("Kode pemeriksaan ini sudah dipakai.");
    }
    const last = row.reviews[0];
    const current = (await closingLedgers(tx, owner, [period], new Date(), true)).get(period)!;
    if (reviewToken !== makeReviewToken(actorId, row.id, last?.id, current)) {
      throw new PaymentActionError("Laporan atau pemeriksaan berubah. Muat ulang dan periksa transaksi terbaru.");
    }
    if (reviewStatus(owner, current, row, last) !== "needs-review") {
      throw new PaymentActionError("Tidak ada perubahan yang perlu diperiksa.");
    }
    await tx.dailyCashClosingReview.create({ data: {
      id: requestId, closingId: row.id, revision: (last?.revision ?? 0) + 1,
      reviewedById: actorId, reviewedByName: owner.name, note, reviewToken, membershipToken: current.membershipToken,
      entryKeys: current.entryKeys, cashNet: current.cashIn - current.cashOut,
    } });
  });
}
