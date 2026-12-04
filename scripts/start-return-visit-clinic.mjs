import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const command = "node scripts/start-return-visit-clinic.mjs";

async function localDockerEnvironment() {
  // Exclude Compose overrides from the facilitator's own clinic, including its .env.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("COMPOSE_")));
  env.COMPOSE_DISABLE_ENV_FILE = "true";
  const endpoint = env.DOCKER_HOST && !env.DOCKER_CONTEXT ? env.DOCKER_HOST :
    (await run("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { env })).stdout.trim();
  if (!endpoint.startsWith("unix:///") && !endpoint.startsWith("npipe:////./pipe/") &&
      !/^tcp:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(endpoint)) {
    throw Error("Pilih Docker lokal untuk menjalankan klinik latihan di komputer ini.");
  }
  return env;
}

function compose(env, project, port) {
  const args = ["compose", "-p", project, "-f", "docker-compose.prod.yml", "-f", "docker-compose.image.yml", "-f", "docker-compose.study.yml"];
  const studyEnv = {
    ...env, POSTGRES_DB: "nexcal_return_visit_study", POSTGRES_USER: "study",
    POSTGRES_PASSWORD: randomBytes(24).toString("hex"), AUTH_SECRET: randomBytes(32).toString("hex"),
    APP_BIND_ADDRESS: "127.0.0.1", APP_PORT: String(port), NEXT_PUBLIC_APP_URL: "http://127.0.0.1:" + port,
    NEXCAL_TIMEZONE: "Asia/Jakarta", NEXT_PUBLIC_APP_NAME: "Klinik latihan", SEED_PASSWORD: "",
    NEXCAL_IMAGE: "", // Use the pinned release in docker-compose.image.yml.
  };
  return (...subcommand) => run("docker", [...args, ...subcommand], { cwd: root, env: studyEnv });
}

async function waitForLocalClinic(url) {
  const deadline = Date.now() + 10_000;
  do {
    try {
      const response = await fetch(url + "/api/health/ready", { redirect: "error", signal: AbortSignal.timeout(2000) });
      if (response.status === 200) return;
    } catch { /* Docker Desktop can take a moment to forward the local port. */ }
    await delay(250);
  } while (Date.now() < deadline);
  throw Error("Klinik latihan belum dapat dibuka dari komputer ini di " + url);
}

export async function startStudyClinic(onStarting) {
  const env = await localDockerEnvironment();
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  const project = "nexcal-study-" + randomBytes(8).toString("hex");
  const url = "http://127.0.0.1:" + port;
  const docker = compose(env, project, port);
  onStarting?.(project);
  try {
    await docker("up", "-d", "--no-build", "--wait", "--wait-timeout", "180");
    const { stdout } = await docker("exec", "-T", "app", "node", "/app/scripts/seed-return-visit-clinic.cjs");
    const { email, password, targetDate, targetLabel, organizationId } = JSON.parse(stdout.trim());
    await waitForLocalClinic(url);
    return { project, url, email, password, targetDate, targetLabel, organizationId };
  } catch (error) {
    try {
      await docker("down", "--volumes");
    } catch (cleanupError) {
      throw Error(error.message + "\nPembersihan gagal: " + cleanupError.message + "\nUlangi dengan " + command + " stop " + project);
    }
    throw error;
  }
}

export async function stopStudyClinic(project) {
  if (!/^nexcal-study-[a-f0-9]{16}$/.test(project ?? "")) throw Error("Gunakan nama sesi dari perintah akhir latihan.");
  const env = await localDockerEnvironment();
  await compose(env, project, 3000)("down", "--volumes");
}

async function main(args) {
  if (args.length === 2 && args[0] === "stop") {
    await stopStudyClinic(args[1]);
    console.log("Klinik latihan dan data sesi sudah dihapus.");
    return;
  }
  if (args.length) throw Error("Penggunaan: " + command + " [stop nama-sesi]");
  const clinic = await startStudyClinic(project => {
    console.log("Menyiapkan klinik latihan lokal… Jika proses terputus, bersihkan sesi dengan " + command + " stop " + project);
  });
  console.log([
    "Klinik latihan siap di " + clinic.url,
    "Email resepsionis: " + clinic.email, "Kata sandi sesi: " + clinic.password,
    "Kunjungan Ayu: " + clinic.targetLabel + ". Dr. Intan, 10.30 terisi, 11.00 tersedia. Sisa di kasir Rp350.000.",
    "", "Buka salah satu sesi Chrome untuk peserta:",
    "node scripts/research-return-visit.cjs biasa " + clinic.url,
    "node scripts/research-return-visit.cjs prototipe " + clinic.url,
    "", "Untuk mengakhiri latihan dan menghapus data sesi ini:", command + " stop " + clinic.project,
  ].join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
