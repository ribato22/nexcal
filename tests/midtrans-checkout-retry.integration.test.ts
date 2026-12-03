import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import nextCache from "next/cache";

test("recover one checkout on the same reservation without taking a released slot or creating a second order", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { paymentExpiredReason } = await import("../src/lib/payment/deposit-hold");
  const { openBookingCheckout } = await import("../src/lib/payment/booking-checkout");
  const day = addDays(startOfDay(new Date()), 3);
  const date = new Date(format(day, "yyyy-MM-dd"));
  const orgs = await Promise.all(["source", "other"].map(name => prisma.organization.create({ data: {
    name, slug: randomUUID(), midtransServerKey: "SB-Mid-server-checkout-fixture",
  } })));
  const [clinic, foreign] = orgs;
  t.after(async () => {
    const members = { organizationId: { in: orgs.map(o => o.id) } };
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: members } } });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.deleteMany({ where: { id: members.organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  const user = (role: "OWNER" | "STAFF" | "RECEPTIONIST", organizationId: string) =>
    prisma.user.create({ data: { role, organizationId, name: role, hashedPassword: "unused", email: randomUUID() + "@example.invalid" } });
  const [owner, provider, outsider, desk] = await Promise.all([
    user("OWNER", clinic.id), user("STAFF", clinic.id), user("OWNER", foreign.id), user("RECEPTIONIST", clinic.id),
  ]);
  const service = await prisma.serviceType.create({ data: {
    userId: provider.id, name: "Konsultasi", duration: 30, price: 600000, dpPercentage: 30,
  } });
  await prisma.schedule.create({ data: { userId: provider.id, dayOfWeek: day.getDay(), startTime: "08:00", endTime: "18:00" } });
  const visit = (hour: number, expired: boolean) => {
    const start = setHours(day, hour);
    return prisma.booking.create({ data: { userId: provider.id, serviceTypeId: service.id, date,
      startTime: start, endTime: addMinutes(start,30), patientName:"Simulasi", patientPhone:"0000000000",
      paymentGateway:"MIDTRANS", totalPrice:350000, dpAmount:175000, paymentDueAt:addMinutes(new Date(), expired ? -5 : 30),
      status: expired ? "CANCELLED" : "PENDING", paymentStatus: expired ? "FAILED" : "UNPAID",
      cancelReason: expired ? paymentExpiredReason : null,
    } });
  };
  const booking = await visit(9,true);
  let actorId: string | null = null;
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previous = loader.cache[authPath];
  const auth = new Module(authPath);
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[authPath] = auth;
  t.after(() => { if (previous) loader.cache[authPath] = previous; else delete loader.cache[authPath]; });
  t.mock.method(nextCache,"revalidatePath",() => {});
  const { retryMidtransCheckoutAction: retry } = await import("../src/actions/admin-bookings");
  const created: string[] = [];
  let failCreate = false, existingCharge = false;
  const gateway = t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "api.sandbox.midtrans.com") {
      if (existingCharge) return Response.json({ status_code:"201", transaction_status:"pending", gross_amount:"175000.00",
        currency:"IDR", order_id:url.pathname.split("/")[2], payment_type:"bank_transfer" });
      return Response.json({ status_code:"404" }, {status:404});
    }
    assert.equal(url.href,"https://app.sandbox.midtrans.com/snap/v1/transactions");
    assert.equal(init?.method,"POST");
    const { transaction_details, item_details, expiry } = JSON.parse(String(init.body));
    const id = item_details[0].id;
    assert.equal(transaction_details.order_id,"NEXCAL-"+id);
    assert.equal(transaction_details.gross_amount,175000);
    assert.ok(expiry.duration > 0);
    if (failCreate) return Response.error();
    created.push(id);
    await delay(50);
    return Response.json({ token:"token-"+id, redirect_url:"https://app.sandbox.midtrans.com/snap/v4/redirection/token-"+id });
  });
  for (actorId of [null, outsider.id, provider.id, desk.id]) assert.equal((await retry(booking.id)).success,false);
  actorId = owner.id;
  assert.equal(gateway.mock.callCount(),0);
  const [a,b] = await Promise.all([retry(booking.id),retry(booking.id)]);
  assert.ok(a.success && b.success);
  const path = "/booking/manage/"+booking.managementToken+"/pay";
  assert.equal(a.paymentPath,path);
  assert.equal(b.paymentPath,path);
  assert.equal(a.booking.hasActiveMidtransCheckout,true);
  assert.equal(a.booking.canRetryMidtransCheckout,false);
  assert.ok(!("paymentUrl" in a.booking) && !("paymentRefId" in a.booking) && !("managementToken" in a.booking));
  assert.deepEqual(created,[booking.id]);
  assert.equal(gateway.mock.callCount(),2);
  const held = await prisma.booking.findUniqueOrThrow({where:{id:booking.id}});
  assert.deepEqual([held.id,held.startTime,held.totalPrice,held.paymentStatus,held.status,held.cancelReason],
    [booking.id,booking.startTime,350000,"UNPAID","PENDING",null]);
  assert.ok(held.paymentDueAt && +held.paymentDueAt>Date.now());
  assert.equal(await prisma.booking.count({where:{userId:provider.id}}),1);
  assert.equal(await prisma.paymentReceipt.count({where:{bookingId:booking.id}}),0);

  const missed = await visit(10,true);
  const replacement = await visit(10,false);
  assert.equal((await retry(missed.id)).success,false);
  assert.equal((await prisma.booking.findUniqueOrThrow({where:{id:replacement.id}})).status,"PENDING");
  const manual = await visit(11,true);
  await prisma.booking.update({where:{id:manual.id},data:{cancelReason:"Dibatalkan oleh pasien."}});
  assert.equal((await retry(manual.id)).success,false);
  const withReference = await visit(12,true);
  await prisma.booking.update({where:{id:withReference.id},data:{paymentRefId:"already-issued"}});
  assert.equal((await retry(withReference.id)).success,false);
  await prisma.paymentReceipt.create({data:{bookingId:booking.id,source:"MIDTRANS",amount:175000,receivedAt:new Date()}});
  assert.equal((await retry(booking.id)).success,false);
  assert.equal(gateway.mock.callCount(),2);

  const ambiguous = await visit(13,true);
  existingCharge = true;
  assert.equal((await retry(ambiguous.id)).success,false);
  assert.deepEqual(created,[booking.id]);
  existingCharge = false;
  failCreate = true;
  assert.equal((await retry(ambiguous.id)).success,false);
  const unchanged = await prisma.booking.findUniqueOrThrow({where:{id:ambiguous.id}});
  assert.deepEqual([unchanged.status,unchanged.paymentStatus,unchanged.paymentUrl,unchanged.paymentDueAt],
    ["CANCELLED","FAILED",null,ambiguous.paymentDueAt]);
  failCreate = false;
  const fresh = await visit(14,false);
  const [first, concurrent] = await Promise.all([openBookingCheckout(fresh.id),retry(fresh.id)]);
  assert.ok(concurrent.success);
  assert.equal(first,concurrent.paymentPath);
  assert.deepEqual(created,[booking.id,fresh.id]);
});
