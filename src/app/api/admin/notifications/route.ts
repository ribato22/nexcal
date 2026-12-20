import { readNotifications } from "@/actions/notifications";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const query = new URL(request.url).searchParams;
  // Poll only pending cases. The desk reader rechecks clinic membership on every request.
  const queue = await readNotifications({
    filter: query.get("filter") ?? undefined, page: Number(query.get("page")),
    caseId: query.get("case") ?? undefined,
  });
  if (!queue) return new Response(null, { status: 403, headers });
  return Response.json(queue, { headers });
}
