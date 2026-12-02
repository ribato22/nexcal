import { randomUUID } from "node:crypto";
import { z } from "zod";

export interface GoogleEventChange {
  eventId: string;
  revision: number;
  operation: "upsert" | "delete";
  isVirtual: boolean;
  startTime: Date;
  endTime: Date;
}

const eventsUrl = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const fields = "id,etag,status,start(dateTime),end(dateTime),extendedProperties(private),hangoutLink,conferenceData(createRequest(status(statusCode)),entryPoints(entryPointType,uri))";
const remoteEvent = z.object({
  id: z.string(),
  etag: z.string().optional(),
  status: z.string().optional(),
  start: z.object({ dateTime: z.string().optional() }).optional(),
  end: z.object({ dateTime: z.string().optional() }).optional(),
  extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
  hangoutLink: z.string().optional(),
  conferenceData: z.object({
    createRequest: z.object({ status: z.object({ statusCode: z.string() }).optional() }).optional(),
    entryPoints: z.array(z.object({ entryPointType: z.string(), uri: z.string() })).optional(),
  }).optional(),
});
type RemoteEvent = z.infer<typeof remoteEvent>;

export class GoogleEventHttpError extends Error {
  constructor(readonly status: number) {
    super("Google Calendar belum menerima perubahan (HTTP " + status + ").");
  }
}

function meetLink(event: RemoteEvent): string | null {
  const video = event.conferenceData?.entryPoints?.find(point => point.entryPointType === "video");
  for (const candidate of [event.hangoutLink, video?.uri]) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.origin === "https://meet.google.com" && !url.username && !url.password && url.pathname.length > 1) return url.href;
    } catch { /* Google may still be provisioning the conference. */ }
  }
  return null;
}

/** Reconcile only an event created by NexCal on this connection. Google-generated IDs from old releases cannot be matched safely. */
export async function syncGoogleEvent(accessToken: string, change: GoogleEventChange): Promise<{ meetingUrl: string | null }> {
  const { eventId, isVirtual, revision } = change;
  if (!/^[0-9a-v]{5,1024}$/.test(eventId) || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Identitas sinkronisasi kalender tidak valid.");
  }
  const itemUrl = eventsUrl + "/" + eventId;
  async function request(method: string, body?: object, etag?: string) {
    const url = new URL(method === "POST" ? eventsUrl : itemUrl);
    if (method !== "DELETE") url.searchParams.set("fields", fields);
    if (isVirtual && (method === "POST" || method === "PATCH")) url.searchParams.set("conferenceDataVersion", "1");
    return fetch(url.href, {
      method, redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: "Bearer " + accessToken,
        ...(body && { "Content-Type": "application/json" }),
        ...(etag && { "If-Match": etag }),
      },
      body: body && JSON.stringify(body),
    }).catch(() => { throw new Error("Google Calendar tidak dapat dihubungi."); });
  }
  async function parse(response: Response) {
    if (!response.ok) throw new GoogleEventHttpError(response.status);
    const result = remoteEvent.safeParse(await response.json().catch(() => null));
    if (!result.success || result.data.id !== eventId) throw new Error("Identitas acara Google tidak sesuai.");
    return result.data;
  }
  async function read() {
    const response = await request("GET");
    if (response.status === 404 || response.status === 410) return null;
    return parse(response);
  }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const times = {
    start: { dateTime: change.startTime.toISOString(), timeZone },
    end: { dateTime: change.endTime.toISOString(), timeZone },
  };
  const extendedProperties = { private: { nexcalEvent: eventId, nexcalRevision: String(revision) } };
  const conferenceRequest = (requestId: string) => ({ createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } });
  let event = await read();
  if (!event) {
    if (change.operation === "delete") return { meetingUrl: null };
    const inserted = await request("POST", {
      id: eventId, summary: isVirtual ? "Janji NexCal" : "Janji terkonfirmasi", visibility: "private", ...times, extendedProperties,
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] },
      ...(isVirtual && { conferenceData: conferenceRequest(eventId) }),
    });
    // Google may have applied an earlier request whose response never reached NexCal.
    event = inserted.status === 409 ? await read() : await parse(inserted);
    if (!event) throw new Error("Acara Google belum tersedia untuk sinkronisasi.");
  }
  if (event.status === "cancelled" && change.operation === "delete") return { meetingUrl: null };
  const marker = event.extendedProperties?.private;
  if (marker?.nexcalEvent !== eventId || !/^[1-9]\d*$/.test(marker.nexcalRevision ?? "") || !event.etag || event.status === "cancelled") {
    throw new Error("Identitas atau status acara Google perlu diperiksa.");
  }
  if (Number(marker.nexcalRevision) > revision) throw new Error("Acara Google sudah menerima perubahan yang lebih baru.");

  if (change.operation === "delete") {
    const removed = await request("DELETE", undefined, event.etag);
    if (!removed.ok && removed.status !== 404 && removed.status !== 410) throw new GoogleEventHttpError(removed.status);
    return { meetingUrl: null };
  }
  const timesDiffer = Date.parse(event.start?.dateTime ?? "") !== +change.startTime ||
    Date.parse(event.end?.dateTime ?? "") !== +change.endTime;
  const conferenceStatus = event.conferenceData?.createRequest?.status?.statusCode;
  const needsConference = isVirtual && !meetLink(event) && (conferenceStatus === "failure" || !event.conferenceData?.createRequest);
  if (timesDiffer || marker.nexcalRevision !== String(revision) || needsConference) {
    event = await parse(await request("PATCH", {
      ...times, extendedProperties,
      ...(needsConference && { conferenceData: conferenceRequest(randomUUID()) }),
    }, event.etag));
  }
  const meetingUrl = isVirtual ? meetLink(event) : null;
  if (isVirtual && !meetingUrl) throw new Error("Tautan Google Meet belum siap.");
  return { meetingUrl };
}
