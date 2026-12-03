import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { truncates } from "bcryptjs";
import { z } from "zod";

export class SetupError extends Error {}

const credentials = z.object({
  email: z.string().trim().pipe(z.email("Masukkan alamat email yang valid.").max(254, "Alamat email maksimal 254 karakter.")),
  password: z.string().min(12, "Gunakan kata sandi minimal 12 karakter.")
    .refine(value => !truncates(value), "Kata sandi melebihi batas 72 byte UTF-8."),
});

const firstOwnerFields = credentials.extend({
  organization: z.string().trim().min(1, "Masukkan nama organisasi.").max(100, "Nama organisasi maksimal 100 karakter."),
  name: z.string().trim().min(2, "Masukkan nama pemilik (minimal 2 karakter).").max(100, "Nama pemilik maksimal 100 karakter."),
});

async function readInteractive(create) {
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
    const profile = create ? {
      organization: await question("Nama organisasi: "),
      name: await question("Nama pemilik: "),
    } : {};
    const email = await question("Email untuk masuk: ");
    const password = await secret("Kata sandi (minimal 12 karakter): ");
    if (await secret("Ulangi kata sandi: ") !== password) throw new SetupError("Kata sandi berbeda.");
    return { ...profile, email, password };
  } catch (error) {
    if (abort.signal.aborted) throw new SetupError("Operasi dibatalkan.");
    throw error;
  } finally {
    terminal.close();
  }
}

async function readJson(fieldList) {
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
    throw new SetupError(`Masukkan satu objek JSON dengan ${fieldList} melalui stdin.`);
  }
}

export async function readOwnerInput(command) {
  const create = command === "first-owner";
  const fields = create ? firstOwnerFields : credentials;
  const fieldList = create ? "organization, name, email, dan password" : "email dan password";
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "--stdin")) {
    throw new SetupError(`Penggunaan: node prisma/${command}.mjs [--stdin]`);
  }
  if (!process.env.DATABASE_URL) throw new SetupError("Tetapkan DATABASE_URL untuk instalasi NexCal.");
  const input = fields.safeParse(args.length ? await readJson(fieldList) : await readInteractive(create));
  if (!input.success) {
    const issue = input.error.issues[0];
    // Print only our labels; never echo rejected field values or raw JSON.
    throw new SetupError(issue.code === "invalid_type"
      ? `Masukkan ${fieldList} sebagai teks.`
      : issue.message);
  }
  return input.data;
}
