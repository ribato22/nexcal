import { Pool } from "pg";

export const dynamic = "force-dynamic";

// Keep short probe deadlines separate from normal booking and reporting queries.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 1200,
  query_timeout: 1200,
  statement_timeout: 1000,
});
// When PostgreSQL stops, pg removes the idle connection. The next probe reconnects.
pool.on("error", () => {});

let checking: Promise<boolean> | undefined;

export async function GET() {
  if (process.env.DATABASE_URL) {
    checking ??= pool.query("SELECT 1").then(() => true, () => false)
      .finally(() => { checking = undefined; });
  }
  const ready = await checking;
  return new Response(null, {
    status: ready ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
