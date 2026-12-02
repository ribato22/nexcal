import { formatISO } from "date-fns";
import { receiptReportQuery, receiptSourceLabel } from "@/lib/payment/receipt-report";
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
  const { where, orderBy, period, daily } = receiptReportQuery(params.get("period") ?? "", bookingId, scope);
  if (!daily) return new Response("Pilih tanggal laporan yang valid (YYYY-MM-DD).", { status: 400, headers });

  // A single statement gives every receipt in this day the same database snapshot.
  const rows = await prisma.paymentReceipt.findMany({
    where, orderBy,
    select: {
      id: true, bookingId: true, source: true, amount: true, receivedAt: true,
      booking: { select: { serviceType: { select: { name: true } } } },
    },
  });
  const records = ["ID penerimaan,ID reservasi,Waktu diterima,Layanan,Sumber,Nominal bruto (IDR)"];
  for (const row of rows) {
    if (!row.receivedAt) continue;
    const fields = [row.id, row.bookingId, formatISO(row.receivedAt), row.booking.serviceType.name, receiptSourceLabel(row.source)];
    records.push([...fields.map(csvText), row.amount].join(","));
  }
  const filename = `nexcal-penerimaan-${period}${bookingId ? "-reservasi" : ""}.csv`;
  return new Response(`\uFEFF${records.join("\r\n")}\r\n`, {
    headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"` },
  });
}
