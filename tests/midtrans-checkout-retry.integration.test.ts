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
      cancelReason: expired ? paymentExpiredReason : null, paymentExpiredAt: expired ? new Date() : null,
    } });
  };
  const booking = await visit(9,true);
  const foreignService = await prisma.serviceType.create({ data: { userId: outsider.id, name: "Layanan lain", duration: 30 } });
  const foreignVisit = await prisma.booking.create({ data: {
    userId: outsider.id, serviceTypeId: foreignService.id, date, patientName: "Pasien klinik lain", patientPhone: "0000000000",
    startTime: booking.startTime, endTime: booking.endTime, paymentGateway: "MIDTRANS", totalPrice: 350000, dpAmount: 175000,
    paymentDueAt: addMinutes(new Date(), 30), paymentUrl: "", paymentRefId: "",
  } });
  let actorId: string | null = null;
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previous = loader.cache[authPath];
  const auth = new Module(authPath);
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[authPath] = auth;
  t.after(() => { if (previous) loader.cache[authPath] = previous; else delete loader.cache[authPath]; });
  t.mock.method(nextCache,"revalidatePath",() => {});
  const { retryMidtransCheckoutAction: retry, getBookings, getDashboardStats } = await import("../src/actions/admin-bookings");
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
  const queue = () => getBookings({ missingCheckout: true });
  actorId = null;
  await assert.rejects(queue, /Unauthorized/);
  for (actorId of [desk.id, provider.id]) {
    const result = await queue();
    assert.equal(result.total, 0);
    assert.deepEqual(result.rows, []);
  }
  assert.equal((await getDashboardStats()).missingCheckoutCount, 0);
  actorId = outsider.id;
  assert.deepEqual((await queue()).rows.map(row => row.id), [foreignVisit.id]);
  assert.equal((await getDashboardStats()).missingCheckoutCount, 1);
  await t.test("only bookings eligible for the recovery action appear in the owner's queue and count", async () => {
    const where = { id: foreignVisit.id };
    const defaults = { paymentGateway: foreignVisit.paymentGateway, paymentUrl: foreignVisit.paymentUrl,
      paymentRefId: foreignVisit.paymentRefId, paymentDueAt: foreignVisit.paymentDueAt, totalPrice: foreignVisit.totalPrice,
      legacyPaymentReview: foreignVisit.legacyPaymentReview };
    async function check(eligible: boolean, reason: string) {
      const [all, filtered, stats] = await Promise.all([getBookings(), queue(), getDashboardStats()]);
      assert.equal(all.rows.find(row => row.id === foreignVisit.id)?.canRetryMidtransCheckout, eligible, reason);
      assert.deepEqual(filtered.rows.map(row => row.id), eligible ? [foreignVisit.id] : [], reason);
      assert.equal(stats.missingCheckoutCount, filtered.total, reason);
    }
    const ineligible: [string, Partial<typeof defaults>][] = [
      ["offline booking", { paymentGateway: null }], ["no payment deadline", { paymentDueAt: null }],
      ["free booking", { totalPrice: 0 }], ["under review", { legacyPaymentReview: true }],
      ["provider reference only", { paymentRefId: "existing-reference" }],
      ["checkout URL only", { paymentUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/issued" }],
    ];
    for (const [reason, override] of ineligible) {
      await prisma.booking.update({ where, data: { ...defaults, ...override } });
      await check(false, reason);
    }
    await prisma.booking.update({ where, data: defaults });
    await prisma.serviceType.update({ where: { id: foreignService.id }, data: { isActive: false } });
    await check(false, "inactive service");
    await prisma.serviceType.update({ where: { id: foreignService.id }, data: { isActive: true } });
    const receipt = await prisma.paymentReceipt.create({ data: { bookingId: foreignVisit.id,
      source: "MIDTRANS", amount: 175000, receivedAt: new Date() } });
    await check(false, "a receipt already exists");
    await prisma.paymentReceipt.delete({ where: { id: receipt.id } });
    await check(true, "legacy empty reference and URL");
  });
  actorId = owner.id;
  assert.deepEqual((await queue()).rows.map(row => row.id), [booking.id]);
  assert.equal((await getDashboardStats()).missingCheckoutCount, 1);
  assert.equal((await getBookings({ missingCheckout: true, status: "PENDING" })).total, 0);
  assert.equal((await getBookings({ missingCheckout: true, search: foreignVisit.patientName })).total, 0);
  assert.equal(gateway.mock.callCount(),0);
  const [a,b] = await Promise.all([retry(booking.id),retry(booking.id)]);
  assert.ok(a.success && b.success);
  const path = "/booking/manage/"+booking.managementToken+"/pay";
  assert.equal(a.paymentPath,path);
  assert.equal(b.paymentPath,path);
  assert.equal(a.booking.hasActiveMidtransCheckout,true);
  assert.equal(a.booking.canRetryMidtransCheckout,false);
  assert.equal((await queue()).total, 0);
  assert.equal((await getDashboardStats()).missingCheckoutCount, 0);
  assert.ok(!("paymentUrl" in a.booking) && !("paymentRefId" in a.booking) && !("managementToken" in a.booking));
  assert.deepEqual(created,[booking.id]);
  assert.equal(gateway.mock.callCount(),2);
  const held = await prisma.booking.findUniqueOrThrow({where:{id:booking.id}});
  assert.deepEqual([held.id,held.startTime,held.totalPrice,held.paymentStatus,held.status,held.cancelReason],
    [booking.id,booking.startTime,350000,"UNPAID","PENDING",null]);
  assert.ok(held.paymentDueAt && +held.paymentDueAt>Date.now());
  assert.equal(held.paymentExpiredAt, null);
  assert.equal(await prisma.booking.count({where:{userId:provider.id}}),1);
  assert.equal(await prisma.paymentReceipt.count({where:{bookingId:booking.id}}),0);

  const missed = await visit(10,true);
  const replacement = await visit(10,false);
  assert.equal((await retry(missed.id)).success,false);
  assert.deepEqual((await prisma.booking.findUniqueOrThrow({where:{id:missed.id}})).paymentExpiredAt, missed.paymentExpiredAt);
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
  const rows = await queue();
  assert.deepEqual(rows.rows.map(row => row.id).sort(), [missed.id, replacement.id].sort());
  assert.equal((await getDashboardStats()).missingCheckoutCount, rows.total);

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
