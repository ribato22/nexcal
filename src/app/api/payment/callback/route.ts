import { after, NextRequest, NextResponse } from "next/server";
import { format } from "date-fns";
import { prisma } from "@/lib/prisma";
import { notifyBookingConfirmed } from "@/lib/whatsapp";
import { pushBookingToCalendar } from "@/lib/gcal";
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
        userId: true,
        paymentGateway: true,
        dpAmount: true,
        totalPrice: true,
        patientName: true,
        patientPhone: true,
        patientNotes: true,
        startTime: true,
        endTime: true,
        managementToken: true,
        serviceType: { select: { name: true, duration: true, isVirtual: true } },
        user: { select: { clinicName: true, organizationId: true } },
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
      case "DENIED_OR_CANCELLED":
      case "REVIEW":
        await applyMidtransStatus(booking.id, verified.status);
        break;
      case "IGNORED":
        break;
      case "PAID": {
        const { confirmed } = await recordMidtransPayment(booking.id, verified.amount, verified.receivedAt);
        if (!confirmed) break;

        after(async () => {
          const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
          const organizationId = booking.user.organizationId;
          const notification = notifyBookingConfirmed({
            patientName: booking.patientName,
            patientPhone: booking.patientPhone,
            serviceName: booking.serviceType.name,
            date: booking.startTime,
            startTime: format(booking.startTime, "HH:mm"),
            duration: booking.serviceType.duration,
            clinicName: booking.user.clinicName || undefined,
            organizationId,
            manageUrl: `${appUrl}/booking/manage/${booking.managementToken}`,
          });
          const calendar = pushBookingToCalendar({
            userId: booking.userId,
            patientName: booking.patientName,
            patientPhone: booking.patientPhone,
            serviceName: booking.serviceType.name,
            startTime: booking.startTime,
            endTime: booking.endTime,
            notes: booking.patientNotes,
            clinicName: booking.user.clinicName,
            organizationId,
            isVirtual: booking.serviceType.isVirtual,
            bookingId: booking.id,
          }).catch(() => console.warn("[Midtrans] Calendar confirmation unavailable."));
          await Promise.all([notification, calendar]);
        });
        break;
      }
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
