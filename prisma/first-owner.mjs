import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client/index.js";
import { hash } from "bcryptjs";
import { readOwnerInput, SetupError } from "./owner-input.mjs";

async function main() {
  const { organization, name, email, password } = await readOwnerInput("first-owner");
  const slug = organization.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "organisasi";
  const hashedPassword = await hash(password, 12);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    await prisma.$transaction(async tx => {
      // Serialize the first-owner check and insert, including concurrent setup or demo seeding.
      await tx.$executeRaw`LOCK TABLE organizations, users IN SHARE ROW EXCLUSIVE MODE`;
      if (await tx.organization.findFirst({ select: { id: true } }) || await tx.user.findFirst({ select: { id: true } })) {
        throw new SetupError("Instalasi ini sudah berisi organisasi atau pengguna. Gunakan akun yang sudah ada.");
      }
      await tx.organization.create({
        data: { name: organization, slug, members: { create: { name, email, hashedPassword, role: "OWNER", clinicName: organization } } },
      });
    }, { isolationLevel: "ReadCommitted" });
  } finally {
    await prisma.$disconnect();
  }
  console.log("Akun pemilik berhasil dibuat. Buka /login untuk masuk.");
}

main().catch(error => {
  console.error(error instanceof SetupError ? error.message : "Penyiapan gagal. Periksa koneksi database dan pastikan migrasi telah diterapkan.");
  process.exitCode = 1;
});
