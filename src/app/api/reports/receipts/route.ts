import { formatISO } from "date-fns";
import { cashierMethodLabel, receiptReportQuery, receiptSourceLabel } from "@/lib/payment/receipt-report";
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
  if (kind !== "receipts" && kind !== "refunds") return new Response("Jenis laporan tidak dikenal.", { status: 400, headers });
  const records: string[] = [];
  if (kind === "refunds") {
    const rows = await prisma.paymentRefund.findMany({
      where: refundWhere, orderBy: refundOrderBy,
      select: { id: true, refundedAt: true, amount: true,
        receipt: { select: { id: true, bookingId: true, source: true,
          booking: { select: { serviceType: { select: { name: true } } } } } } },
    });
    records.push("ID pengembalian,ID penerimaan asal,ID reservasi,Waktu pengembalian,Layanan,Sumber penerimaan,Nominal pengembalian (IDR)");
    for (const row of rows) {
      const { receipt } = row;
      const fields = [row.id, receipt.id, receipt.bookingId, formatISO(row.refundedAt), receipt.booking.serviceType.name, receiptSourceLabel(receipt.source)];
      records.push([...fields.map(csvText), row.amount].join(","));
    }
  } else {
    // Existing API clients can continue reading the original six-column export.
    const includeMethod = params.get("cashierMethod") === "1";
    const rows = await prisma.paymentReceipt.findMany({
      where, orderBy,
      select: { id: true, bookingId: true, source: true, cashierMethod: true, amount: true, receivedAt: true,
        booking: { select: { serviceType: { select: { name: true } } } } },
    });
    records.push("ID penerimaan,ID reservasi,Waktu diterima,Layanan,Sumber,Nominal bruto (IDR)" + (includeMethod ? ",Metode kasir" : ""));
    for (const row of rows) {
      if (!row.receivedAt) continue;
      const fields = [row.id, row.bookingId, formatISO(row.receivedAt), row.booking.serviceType.name, receiptSourceLabel(row.source)];
      const record = [...fields.map(csvText), row.amount];
      if (includeMethod) record.push(csvText(row.source === "MANUAL" ? cashierMethodLabel(row.cashierMethod) : ""));
      records.push(record.join(","));
    }
  }
  const filename = `nexcal-${kind === "refunds" ? "pengembalian" : "penerimaan"}-${period}${bookingId ? "-reservasi" : ""}.csv`;
  return new Response(`\uFEFF${records.join("\r\n")}\r\n`, {
    headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` },
  });
}
