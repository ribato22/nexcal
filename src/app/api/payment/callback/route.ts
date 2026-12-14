import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { MidtransProvider, parseMidtransNotification } from "@/lib/payment/midtrans";
import { applyMidtransStatus, recordMidtransPayment } from "@/lib/payment/receipts";

export async function POST(request: NextRequest) {
  const notification = parseMidtransNotification(await request.json().catch(() => null));
  if (!notification) {
    return NextResponse.json({ error: "Invalid notification" }, { status: 400 });
  }

  try {
    const bookingId = notification.order_id.slice("NEXCAL-".length);
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        paymentGateway: true,
        dpAmount: true,
        totalPrice: true,
        user: { select: { organizationId: true } },
      },
    });
    if (booking?.paymentGateway !== "MIDTRANS") {
      return NextResponse.json({ error: "Invalid notification" }, { status: 403 });
    }

    const provider = new MidtransProvider(booking.user.organizationId);
    const verified = await provider.verifyNotification(
      notification, booking.id, booking.dpAmount || booking.totalPrice,
    );
    switch (verified.status) {
      case "REJECTED":
        return NextResponse.json({ error: "Invalid notification" }, { status: 403 });
      case "UNAVAILABLE":
        console.warn("[Midtrans] Could not verify payment status. Callback will be retried.");
        return NextResponse.json({ error: "Verification unavailable" }, { status: 503 });
      case "PENDING":
      case "FAILED":
      case "EXPIRED":
      case "DENIED_OR_CANCELLED":
      case "REFUND_NOTICE":
      case "REVIEW":
        await applyMidtransStatus(booking.id, verified.status);
        break;
      case "IGNORED":
        break;
      case "PAID":
        await recordMidtransPayment(booking.id, verified.amount, verified.receivedAt);
        break;
    }

    return NextResponse.json({ status: "ok" });
  } catch {
    console.error("[Midtrans] Payment notification processing unavailable.");
    return NextResponse.json({ error: "Processing unavailable" }, { status: 503 });
  }
}

export async function GET() {
  return NextResponse.json({
    service: "NexCal Payment Webhook",
    status: "active",
    endpoint: "POST /api/payment/callback",
  });
}
