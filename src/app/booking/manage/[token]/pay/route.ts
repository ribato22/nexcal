import { prisma } from "@/lib/prisma";
import { activeSnapUrl } from "@/lib/payment/checkout-link";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const booking = token.length >= 10 ? await prisma.booking.findUnique({
    where: { managementToken: token },
    select: {
      status: true, paymentStatus: true, paymentGateway: true, paymentUrl: true, totalPrice: true, paymentDueAt: true,
      _count: { select: { receipts: true } },
    },
  }) : null;
  const checkoutUrl = booking && activeSnapUrl(booking, booking._count.receipts > 0);

  return new Response(null, {
    status: 303,
    headers: {
      Location: checkoutUrl ?? `/booking/manage/${encodeURIComponent(token)}`,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
