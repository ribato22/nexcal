import { readDeskToday } from "@/lib/desk-today";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const params = new URL(request.url).searchParams;
  const snapshot = await readDeskToday(params.get("handoff") === "1"
    ? { previous: Number(params.get("previous")), upcoming: Number(params.get("upcoming")) }
    : undefined);
  if (!snapshot) return new Response(null, { status: 403, headers });
  return Response.json(snapshot, { headers });
}
