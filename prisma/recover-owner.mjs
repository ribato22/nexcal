import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client/index.js";
import { hash } from "bcryptjs";
import { readOwnerInput, SetupError } from "./owner-input.mjs";

async function main() {
  const { email, password } = await readOwnerInput("recover-owner");
  const hashedPassword = await hash(password, 12);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    // Invalidate earlier logins and any unfinished Calendar authorization in the same write.
    const result = await prisma.user.updateMany({
      where: { email, role: "OWNER", deactivatedAt: null },
      data: { hashedPassword, sessionVersion: { increment: 1 },
        googleLinkHash: null, googleLinkVerifier: null, googleLinkExpiresAt: null },
    });
    if (result.count !== 1) throw new SetupError("Akun pemilik aktif dengan alamat email tersebut tidak ditemukan.");
  } finally {
    await prisma.$disconnect();
  }
  console.log("Kata sandi pemilik berhasil diganti. Masuk kembali melalui /login.");
}

main().catch(error => {
  console.error(error instanceof SetupError ? error.message : "Pemulihan gagal. Periksa koneksi database dan pastikan migrasi telah diterapkan.");
  process.exitCode = 1;
});
