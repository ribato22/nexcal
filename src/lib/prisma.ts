import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient() {
  // The pg adapter reads TIMESTAMPTZ wall times as UTC. Use UTC on every
  // pooled connection, independent of PostgreSQL's or the clinic's zone.
  const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
  const inherited = url?.searchParams.get("options") ?? process.env.PGOPTIONS;
  const options = [inherited, "-c timezone=UTC"].filter(Boolean).join(" ");
  // node-postgres gives options in a URL precedence over pool options.
  url?.searchParams.delete("options");
  const adapter = new PrismaPg({ connectionString: url?.toString(), options });
  return new PrismaClient({ adapter });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
