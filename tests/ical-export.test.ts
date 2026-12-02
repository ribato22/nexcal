import assert from "node:assert/strict";
import test from "node:test";
import { buildICalendar } from "../src/lib/ical-export";

test("iCalendar text uses UTC, escaped properties and 75-octet UTF-8 lines", () => {
  const summary = "Konsultasi, pagi; " + "🗓️".repeat(24) + "\r\nLOCATION:fake\\value";
  const output = buildICalendar([{
    uid: "test@nexcal", summary, sequence: 1,
    start: new Date("2030-01-02T10:00:00+07:00"), end: new Date("2030-01-02T10:30:00+07:00"),
    stamp: new Date("2030-01-01T01:02:03.456Z"),
  }]);
  for (const line of output.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75);
  const unfolded = output.replaceAll("\r\n ", "");
  assert.ok(unfolded.includes("DTSTART:20300102T030000Z\r\nDTEND:20300102T033000Z"));
  assert.ok(unfolded.includes("DTSTAMP:20300101T010203Z"));
  assert.ok(unfolded.includes("SEQUENCE:1"));
  assert.ok(unfolded.includes("SUMMARY:Konsultasi\\, pagi\\; " + "🗓️".repeat(24) + "\\nLOCATION:fake\\\\value\r\n"));
  assert.ok(unfolded.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!unfolded.includes("\r\nLOCATION:"));
});
