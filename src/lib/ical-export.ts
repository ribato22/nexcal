export interface CalendarExportEvent {
  uid: string;
  start: Date;
  end: Date;
  stamp: Date;
  summary: string;
  sequence?: number;
  status?: "CONFIRMED" | "CANCELLED";
}

const encoder = new TextEncoder();

function utcStamp(date: Date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function escapeText(value: string) {
  return value.replaceAll("\\", "\\\\").replace(/\r\n|\r|\n/g, "\\n")
    .replace(/[;,]/g, "\\$&")
    .replace(/\p{Cc}/gu, "");
}

// RFC 5545 limits physical lines to 75 octets, including a continuation space.
function foldLine(line: string) {
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (size + bytes > 75) {
      parts.push(current);
      current = " ";
      size = 1;
    }
    current += character;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n");
}

export function buildICalendar(events: readonly CalendarExportEvent[]): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//NexCal//Booking Calendar//ID", "CALSCALE:GREGORIAN"];
  for (const event of events) {
    lines.push(
      "BEGIN:VEVENT",
      "UID:" + escapeText(event.uid),
      "DTSTAMP:" + utcStamp(event.stamp),
      "DTSTART:" + utcStamp(event.start),
      "DTEND:" + utcStamp(event.end),
      "SUMMARY:" + escapeText(event.summary),
      "STATUS:" + (event.status ?? "CONFIRMED"),
      "SEQUENCE:" + (event.sequence ?? 0),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR", "");
  return lines.map(foldLine).join("\r\n");
}
