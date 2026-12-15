import { readDeskToday } from "@/lib/desk-today";

export async function GET() {
  const headers = { "Cache-Control": "private, no-store" };
  const snapshot = await readDeskToday();
  if (!snapshot) return new Response(null, { status: 403, headers });
  return Response.json(snapshot, { headers });
}
