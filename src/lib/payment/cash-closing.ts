import { createHash } from "node:crypto";
import { Prisma, type DailyCashClosing } from "@prisma/client";
import { addMonths, format, isValid, parseISO } from "date-fns";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { toDatabaseDate } from "@/lib/booking-date";
import type { DataScope } from "@/lib/rbac";
import { receiptPeriodTotals, receiptReportQuery } from "./receipt-report";
import { PaymentActionError } from "./receipts";

type Totals = Awaited<ReturnType<typeof receiptPeriodTotals>>;
type Clinic = Pick<DataScope, "organizationId" | "currentUserId">;

export interface CashClosingView {
  dayToken: string;
  saved: null | {
    opening: string; counted: string; expected: string; variance: string; cashIn: string; cashOut: string;
    closedAt: string; closedByName: string; note: string; needsReview: boolean;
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

function clinicLedgerToken(clinic: Clinic, period: string, totals: Totals) {
  const { cashIn, cashOut, unknownReceipts, unknownRefunds } = totals.cashMovement;
  // Counts catch additional entries even when offsetting payments leave net cash unchanged.
  return digest([clinic.organizationId ? "org" : "solo", clinic.organizationId ?? clinic.currentUserId, period,
    totals.count, totals.total, totals.refundCount, totals.refundTotal, cashIn, cashOut, unknownReceipts, unknownRefunds]);
}

function closingKey(clinic: Clinic, period: string): Prisma.DailyCashClosingWhereUniqueInput {
  const date = new Date(period);
  return clinic.organizationId
    ? { organizationId_period: { organizationId: clinic.organizationId, period: date } }
    : { soloOwnerId_period: { soloOwnerId: clinic.currentUserId, period: date } };
}

function savedView(row: DailyCashClosing, currentToken: string): NonNullable<CashClosingView["saved"]> {
  const expected = row.opening + row.cashIn - row.cashOut;
  return {
    opening: row.opening.toString(), counted: row.counted.toString(), expected: expected.toString(),
    variance: (row.counted - expected).toString(), cashIn: row.cashIn.toString(), cashOut: row.cashOut.toString(),
    closedAt: row.closedAt.toISOString(), closedByName: row.closedByName, note: row.note, needsReview: row.ledgerToken !== currentToken,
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

export async function readMonthlyClosingHistory(tx: Prisma.TransactionClient, scope: DataScope, monthStart: Date) {
  if (!(await isCurrentOwner(tx, scope))) return null;
  const clinic = scope.organizationId ? { organizationId: scope.organizationId } : { soloOwnerId: scope.currentUserId };
  const rows = await tx.dailyCashClosing.findMany({
    where: { ...clinic, period: { gte: toDatabaseDate(monthStart), lt: toDatabaseDate(addMonths(monthStart, 1)) } },
    select: { period: true, closedByName: true, opening: true, cashIn: true, cashOut: true, counted: true },
    orderBy: { period: "desc" },
  });
  return rows.map(row => ({
    period: row.period.toISOString().slice(0, 10), closedByName: row.closedByName,
    variance: (row.counted - (row.opening + row.cashIn - row.cashOut)).toString(),
  }));
}

export async function readDailyCashClosing(tx: Prisma.TransactionClient, scope: DataScope, period: string, totals: Totals): Promise<CashClosingView | null> {
  if (!validClosingDay(period) || !(await isCurrentOwner(tx, scope))) return null;
  const row = await tx.dailyCashClosing.findUnique({ where: closingKey(scope, period) });
  const ledgerToken = clinicLedgerToken(scope, period, totals);
  return { dayToken: digest([scope.currentUserId, ledgerToken]), saved: row && savedView(row, ledgerToken) };
}

export async function saveDailyCashClosing(actorId: string, input: CashClosingInput): Promise<void> {
  const parsed = closingInput.safeParse(input);
  if (!parsed.success) throw new PaymentActionError(parsed.error.issues[0].message);
  const { period, dayToken, note } = parsed.data;
  const opening = BigInt(parsed.data.opening);
  const counted = BigInt(parsed.data.counted);

  for (let attempt = 1; ; attempt++) {
    try {
      await prisma.$transaction(async tx => {
        const [owner] = await tx.$queryRaw<{ organizationId: string | null; name: string }[]>`
          SELECT organization_id AS "organizationId", name FROM users
          WHERE id = ${actorId} AND role = 'OWNER' AND deactivated_at IS NULL FOR SHARE`;
        if (!owner) throw new PaymentActionError("Tutup kas hanya tersedia untuk pemilik klinik aktif.");
        const { organizationId } = owner;
        const clinic = { currentUserId: actorId, organizationId };
        const existing = await tx.dailyCashClosing.findUnique({ where: closingKey(clinic, period) });
        if (existing) {
          if (existing.closedById === actorId && existing.opening === opening && existing.counted === counted &&
              existing.note === note && dayToken === digest([actorId, existing.ledgerToken])) return;
          throw new PaymentActionError("Kas pada tanggal ini sudah ditutup. Muat ulang untuk melihat hasil yang tersimpan.");
        }

        const members = organizationId ? await tx.user.findMany({ where: { organizationId }, select: { id: true } }) : [];
        const userFilter = organizationId ? { userId: { in: members.map(member => member.id) } } : { userId: actorId };
        const scope: DataScope = { ...clinic, role: "OWNER", userFilter };
        const { where, refundWhere } = receiptReportQuery(period, "", scope);
        const totals = await receiptPeriodTotals(tx, where, refundWhere);
        const { cashIn, cashOut, unknownReceipts, unknownRefunds } = totals.cashMovement;
        if (unknownReceipts || unknownRefunds) throw new PaymentActionError("Ada transaksi dengan metode belum tercatat. Periksa bukti kas terlebih dahulu.");
        if (![cashIn, cashOut, totals.total, totals.refundTotal].every(Number.isSafeInteger)) {
          throw new PaymentActionError("Total laporan melebihi batas perhitungan kas.");
        }
        const ledgerToken = clinicLedgerToken(clinic, period, totals);
        if (dayToken !== digest([actorId, ledgerToken])) {
          throw new PaymentActionError("Laporan kas berubah. Muat ulang dan cocokkan kembali sebelum menyimpan.");
        }
        await tx.dailyCashClosing.create({ data: {
          organizationId, soloOwnerId: organizationId ? null : actorId, period: new Date(period),
          closedById: actorId, closedByName: owner.name, opening, counted, cashIn, cashOut, ledgerToken, note,
        } });
      }, { isolationLevel: "RepeatableRead" });
      return;
    } catch (error) {
      // A competing close may commit after this transaction took its snapshot. Read the winner on retry.
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code) && attempt < 3) continue;
      throw error;
    }
  }
}
