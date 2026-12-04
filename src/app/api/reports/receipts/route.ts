import { formatISO } from "date-fns";
import { cashierMethodLabel, receiptPeriodTotals, receiptReportQuery, receiptSourceLabel } from "@/lib/payment/receipt-report";
import { refundMethodLabel } from "@/lib/payment/refund-method";
import { prisma } from "@/lib/prisma";
import { getDataScope } from "@/lib/rbac";

function csvText(value: string) {
  // Quoting delimiters is separate from preventing spreadsheet formula evaluation.
  const needsTextPrefix = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(value);
  return `"${needsTextPrefix ? "'" : ""}${value.replaceAll('"', '""')}"`;
}

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const scope = await getDataScope();
  if (!scope) return new Response("Silakan masuk untuk mengunduh laporan.", { status: 401, headers });

  const params = new URL(request.url).searchParams;
  const bookingId = params.get("booking") ?? "";
  const { where, orderBy, refundWhere, refundOrderBy, period, daily } = receiptReportQuery(params.get("period") ?? "", bookingId, scope);
  if (!daily) return new Response("Pilih tanggal laporan yang valid (YYYY-MM-DD).", { status: 400, headers });

  const kind = params.get("kind") ?? "receipts";
  if (kind !== "receipts" && kind !== "refunds" && kind !== "cash-summary") return new Response("Jenis laporan tidak dikenal.", { status: 400, headers });
  const records: string[] = [];
  if (kind === "cash-summary") {
    if (scope.role !== "OWNER") return new Response("Rekap kas klinik hanya tersedia untuk pemilik.", { status: 403, headers });
    if (bookingId) return new Response("Pilih laporan harian untuk seluruh klinik.", { status: 400, headers });
    const { cashMovement: cash } = await prisma.$transaction(
      tx => receiptPeriodTotals(tx, where, refundWhere), { isolationLevel: "RepeatableRead" },
    );
    records.push("Tanggal,Tunai masuk laci (IDR),Tunai keluar untuk pengembalian (IDR),Perubahan kas tunai tercatat (IDR),Penerimaan dengan metode belum tercatat (IDR),Pengembalian dengan metode belum tercatat (IDR)");
    records.push([csvText(period), cash.cashIn, cash.cashOut, cash.net, cash.unknownReceipts, cash.unknownRefunds].join(","));
  } else if (kind === "refunds") {
    const includeMethod = params.get("refundMethod") === "1";
    const rows = await prisma.paymentRefund.findMany({
      where: refundWhere, orderBy: refundOrderBy,
      select: { id: true, refundedAt: true, method: true, amount: true,
        receipt: { select: { id: true, bookingId: true, source: true,
          serviceType: { select: { name: true } } } } },
    });
    records.push("ID pengembalian,ID penerimaan asal,ID reservasi,Waktu pengembalian,Layanan,Sumber penerimaan,Nominal pengembalian (IDR)" + (includeMethod ? ",Cara pengembalian" : ""));
    for (const row of rows) {
      const { receipt } = row;
      const fields = [row.id, receipt.id, receipt.bookingId, formatISO(row.refundedAt), receipt.serviceType.name, receiptSourceLabel(receipt.source)];
      const record = [...fields.map(csvText), row.amount];
      if (includeMethod) record.push(csvText(refundMethodLabel(row.method)));
      records.push(record.join(","));
    }
  } else {
    // Existing API clients can continue reading the original six-column export.
    const includeMethod = params.get("cashierMethod") === "1";
    const rows = await prisma.paymentReceipt.findMany({
      where, orderBy,
      select: { id: true, bookingId: true, source: true, cashierMethod: true, amount: true, receivedAt: true,
        serviceType: { select: { name: true } } },
    });
    records.push("ID penerimaan,ID reservasi,Waktu diterima,Layanan,Sumber,Nominal bruto (IDR)" + (includeMethod ? ",Metode kasir" : ""));
    for (const row of rows) {
      if (!row.receivedAt) continue;
      const fields = [row.id, row.bookingId, formatISO(row.receivedAt), row.serviceType.name, receiptSourceLabel(row.source)];
      const record = [...fields.map(csvText), row.amount];
      if (includeMethod) record.push(csvText(row.source === "MANUAL" ? cashierMethodLabel(row.cashierMethod) : ""));
      records.push(record.join(","));
    }
  }
  const fileKind = { receipts: "penerimaan", refunds: "pengembalian", "cash-summary": "kas-harian" }[kind];
  const filename = `nexcal-${fileKind}-${period}${bookingId ? "-reservasi" : ""}.csv`;
  return new Response(`\uFEFF${records.join("\r\n")}\r\n`, {
    headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` },
  });
}
