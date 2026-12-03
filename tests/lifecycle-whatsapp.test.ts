import assert from "node:assert/strict";
import test from "node:test";
import { normalizeReminderPhone } from "../src/lib/reminder-phone";

test("reminders preserve explicit country codes and reject ambiguous destinations", () => {
  for (const value of ["0812-3456-7890", "81234567890", "6281234567890", "+62 81234567890"]) {
    assert.equal(normalizeReminderPhone(value), "6281234567890");
  }
  assert.equal(normalizeReminderPhone("+44 7700 900123"), "447700900123");
  for (const value of ["447700900123", "+08-123456789", "081++2345678", "080", "0800 ext 12345"]) {
    assert.equal(normalizeReminderPhone(value), null);
  }
});

test("lifecycle messages use the latest schedule and distinguish an unknown delivery from a rejection", async t => {
  process.env.MULTIWA_API_URL = "https://gateway.example.invalid/";
  process.env.MULTIWA_API_KEY = "testing-only";
  process.env.MULTIWA_SESSION_ID = "appointment desk";
  const { sendLifecycleWhatsApp, WhatsAppDeliveryUncertainError } = await import("../src/lib/whatsapp");
  const info = {
    patientName: "Fixture", patientPhone: "081234567890", serviceName: "Consultation", providerName: "Intan",
    date: new Date(2035, 0, 9, 0, 15), startTime: "00:15", duration: 30, isVirtual: true,
    manageUrl: "https://appointments.example.invalid/booking/manage/fixture",
  };
  const sent: string[] = [];
  const post = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://gateway.example.invalid/api/sessions/appointment%20desk/messages/send");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
    const payload = JSON.parse(String(init.body));
    assert.equal(payload.to, "6281234567890");
    sent.push(payload.text);
    return new Response(null, { status: 200 });
  });
  await sendLifecycleWhatsApp("confirmed", info);
  assert.match(sent[0], /Google Meet/);
  assert.match(sent[0], /Praktisi: Intan/);
  assert.match(sent[0], /\/booking\/manage\/fixture/);
  assert.doesNotMatch(sent[0], /datang/i);
  await sendLifecycleWhatsApp("rescheduled", info);
  assert.match(sent[1], /00:15/);
  assert.match(sent[1], /Praktisi: Intan/);
  assert.doesNotMatch(sent[1], /dikonfirmasi/i);
  await sendLifecycleWhatsApp("cancelled", info, "Permintaan pasien");
  assert.match(sent[2], /Permintaan pasien/);
  post.mock.mockImplementationOnce(async () => new Response(null, { status: 429 }));
  await assert.rejects(sendLifecycleWhatsApp("confirmed", info),
    err => err instanceof Error && !(err instanceof WhatsAppDeliveryUncertainError) && /429/.test(err.message));
  post.mock.mockImplementationOnce(async () => { throw new TypeError("network error"); });
  await assert.rejects(sendLifecycleWhatsApp("confirmed", info), WhatsAppDeliveryUncertainError);
  post.mock.mockImplementationOnce(async () => new Response(null, { status: 504 }));
  await assert.rejects(sendLifecycleWhatsApp("confirmed", info), WhatsAppDeliveryUncertainError);
});
