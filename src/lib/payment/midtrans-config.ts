import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { midtransKeyError, midtransSignatureInputError } from "./midtrans-key";

function validateConfig(server: string, client: string, signingSecret: string, isProduction: boolean) {
  const serverKey = server.trim();
  if (!serverKey || midtransKeyError(serverKey, "server", isProduction) ||
      midtransKeyError(client, "client", isProduction) || midtransSignatureInputError(signingSecret, false)) {
    return null;
  }
  return {
    serverKey,
    signatureSecretKey: signingSecret.trim() || serverKey,
    isProduction,
    baseUrl: isProduction ? "https://app.midtrans.com" : "https://app.sandbox.midtrans.com",
  };
}

export type MidtransConfig = NonNullable<ReturnType<typeof validateConfig>>;

export async function getMidtransConfig(organizationId?: string | null, db: Pick<Prisma.TransactionClient, "organization"> = prisma) {
  if (organizationId) {
    const org = await db.organization.findUnique({
      where: { id: organizationId },
      select: {
        midtransServerKey: true, midtransClientKey: true,
        midtransSignatureSecretKey: true, midtransIsProd: true,
      },
    });
    // A configured merchant keeps its own credentials even if they need repair.
    if (org?.midtransServerKey) {
      return validateConfig(org.midtransServerKey, org.midtransClientKey ?? "",
        org.midtransSignatureSecretKey ?? "", org.midtransIsProd);
    }
  }
  const mode = process.env.MIDTRANS_IS_PRODUCTION ?? "false";
  if (mode !== "false" && mode !== "true") return null;
  return validateConfig(process.env.MIDTRANS_SERVER_KEY ?? "", process.env.MIDTRANS_CLIENT_KEY ?? "",
    process.env.MIDTRANS_SIGNATURE_SECRET_KEY ?? "", mode === "true");
}
