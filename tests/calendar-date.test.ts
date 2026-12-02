import assert from "node:assert/strict";
import test from "node:test";
import { bookingDayRange, formatBookingTime, fromDatabaseDate, toDatabaseDate } from "../src/lib/booking-date";
import { getAvailableSlots } from "../src/lib/slots";

test("appointment times stay in the scheduling zone when viewed from another zone", () => {
  const instant = "2026-12-03T14:00:00Z";
  assert.equal(formatBookingTime(instant, "UTC"), "14:00");
  assert.equal(formatBookingTime(new Date(instant), "Asia/Jakarta"), "21:00");
  assert.equal(formatBookingTime("2026-12-03T17:00:00Z", "Asia/Jakarta"), "00:00");
});

test("a date override blocks the selected calendar day in each server timezone", () => {
  const originalZone = process.env.TZ;
  try {
    for (const zone of ["UTC", "Asia/Jakarta", "America/Los_Angeles"]) {
      process.env.TZ = zone;
      const monday = new Date(2035, 0, 8);
      const schedule = [{ dayOfWeek: 1, startTime: "09:00", endTime: "09:30" }];
      const override = {
        date: new Date("2035-01-08T00:00:00Z"), // Prisma representation of a SQL DATE
        isBlocked: true, startTime: null, endTime: null,
      };
      assert.deepEqual(getAvailableSlots(monday, schedule, [override], [], 30), [], zone);
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});

test("a SQL date keeps its calendar label and a scheduling day ends at the next local midnight", () => {
  const originalZone = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    const day = fromDatabaseDate(new Date("2030-03-10T00:00:00Z"));
    assert.deepEqual([day.getFullYear(), day.getMonth() + 1, day.getDate()], [2030, 3, 10]);
    assert.equal(toDatabaseDate(day).toISOString(), "2030-03-10T00:00:00.000Z");
    const range = bookingDayRange(day);
    assert.equal(range.gte.toISOString(), "2030-03-10T08:00:00.000Z");
    assert.equal(range.lt.toISOString(), "2030-03-11T07:00:00.000Z");

    process.env.TZ = "America/Santiago";
    const midnightTransition = bookingDayRange(new Date(2024, 8, 8, 12));
    assert.equal(midnightTransition.gte.getHours(), 1);
    assert.equal(midnightTransition.lt.getDate(), 9);
    assert.equal(midnightTransition.lt.getHours(), 0);
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});
