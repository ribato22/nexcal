import { readWaitlist } from "@/actions/waitlist";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const page = Number(new URL(request.url).searchParams.get("page"));
  // The same query as the desk page checks current membership and masks phone numbers.
  const queue = await readWaitlist(page);
  if (!queue) return new Response(null, { status: 403, headers });
  return Response.json(queue, { headers });
}
