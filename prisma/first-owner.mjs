import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client/index.js";
import { hash, truncates } from "bcryptjs";
import { z } from "zod";

class SetupError extends Error {}

const fields = z.object({
  organization: z.string().trim().min(1, "Masukkan nama organisasi.").max(100, "Nama organisasi maksimal 100 karakter."),
  name: z.string().trim().min(2, "Masukkan nama pemilik (minimal 2 karakter).").max(100, "Nama pemilik maksimal 100 karakter."),
  email: z.string().trim().pipe(z.email("Masukkan alamat email yang valid.").max(254, "Alamat email maksimal 254 karakter.")),
  password: z.string().min(12, "Gunakan kata sandi minimal 12 karakter.")
    .refine(value => !truncates(value), "Kata sandi melebihi batas 72 byte UTF-8."),
});

async function readInteractive() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new SetupError("Gunakan terminal interaktif atau opsi --stdin untuk membaca JSON dari stdin.");
  }
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (hidden) done();
      else process.stdout.write(chunk, encoding, done);
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const abort = new AbortController();
  const cancel = () => abort.abort();
  terminal.on("SIGINT", cancel);
  terminal.on("close", cancel);
  const question = prompt => terminal.question(prompt, { signal: abort.signal });
  async function secret(prompt) {
    process.stdout.write(prompt);
    hidden = true;
    try {
      return await question("");
    } finally {
      hidden = false;
      process.stdout.write("\n");
    }
  }
  try {
    const organization = await question("Nama organisasi: ");
    const name = await question("Nama pemilik: ");
    const email = await question("Email untuk masuk: ");
    const password = await secret("Kata sandi (minimal 12 karakter): ");
    if (await secret("Ulangi kata sandi: ") !== password) throw new SetupError("Kata sandi berbeda.");
    return { organization, name, email, password };
  } catch (error) {
    if (abort.signal.aborted) throw new SetupError("Pembuatan akun dibatalkan.");
    throw error;
  } finally {
    terminal.close();
  }
}

async function readJson() {
  if (process.stdin.isTTY) throw new SetupError("Untuk memasukkan kata sandi di terminal, jalankan tanpa --stdin.");
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 8192) throw new SetupError("Data pengaturan terlalu panjang.");
  }
  try {
    return JSON.parse(input.trim());
  } catch {
    throw new SetupError("Masukkan satu objek JSON dengan organization, name, email, dan password melalui stdin.");
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "--stdin")) {
    throw new SetupError("Penggunaan: node prisma/first-owner.mjs [--stdin]");
  }
  if (!process.env.DATABASE_URL) throw new SetupError("Tetapkan DATABASE_URL untuk instalasi NexCal.");
  const input = fields.safeParse(args.length ? await readJson() : await readInteractive());
  if (!input.success) {
    const issue = input.error.issues[0];
    // Print only our labels; never echo rejected field values or raw JSON.
    throw new SetupError(issue.code === "invalid_type"
      ? "Masukkan organization, name, email, dan password sebagai teks."
      : issue.message);
  }

  const { organization, name, email, password } = input.data;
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
