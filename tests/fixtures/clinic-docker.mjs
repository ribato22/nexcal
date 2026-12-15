import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

export async function clinicDocker(t, directory, origin, { authSecret = randomUUID(), override } = {}) {
  assert.ok(process.env.NEXCAL_SMOKE_IMAGE, "Set NEXCAL_SMOKE_IMAGE to the local production image to test.");
  const project = "nexcal-https-" + randomUUID();
  const envFile = join(directory, project + ".env");
  await writeFile(envFile, "", { mode: 0o600 });
  const env = { ...process.env, NEXCAL_IMAGE: process.env.NEXCAL_SMOKE_IMAGE, APP_BIND_ADDRESS: "127.0.0.1", APP_PORT: "0",
    NEXT_PUBLIC_APP_URL: origin, NEXCAL_TIMEZONE: "Asia/Jakarta", AUTH_SECRET: authSecret,
    POSTGRES_USER: "clinic", POSTGRES_DB: "clinic", POSTGRES_PASSWORD: randomUUID(), SEED_PASSWORD: "",
    NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" };
  const args = ["compose", "-p", project, "--env-file", envFile, "-f", "docker-compose.prod.yml", "-f", "docker-compose.image.yml"];
  if (override) args.push("-f", override);
  function docker(command, input) {
    try {
      const timeout = command[0] === "compose" && command[args.length] === "up" ? 330_000 : 150_000;
      return execFileSync("docker", command, { cwd: root, env, input, timeout, encoding: "utf8", stdio: "pipe" }).trim();
    } catch {
      // Child output can include private settings and bearer links. Identify the operation only.
      const operation = command[0] === "compose" ? command[args.length] : command[0];
      throw Error("Docker failed during " + operation + " for " + project);
    }
  }
  const compose = (command, input) => docker([...args, ...command], input);
  const sql = statement => compose(["exec", "-T", "db", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "clinic", "-d", "clinic"], statement);
  function identifyDb() {
    const container = compose(["ps", "-q", "db"]);
    const volume = docker(["inspect", "-f", '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}', container]);
    assert.equal(volume, project + "_postgres_data");
    return { container, volume };
  }
  function locateUpstream() {
    const binding = /^127\.0\.0\.1:(\d+)$/.exec(compose(["port", "app", "3000"]));
    assert.ok(binding, "Expected the application's private, dynamic loopback port.");
    return Number(binding[1]);
  }
  const expectedImage = docker(["image", "inspect", "-f", "{{.Id}}", env.NEXCAL_IMAGE]);
  let needsCleanup = false;
  function up(...services) {
    // A failed health check can still leave a container and volume behind.
    needsCleanup = true;
    compose(["up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "270", ...services]);
  }
  function down() {
    if (!needsCleanup) return;
    compose(["down", "--volumes"]);
    needsCleanup = false;
  }
  t.after(down);
  return { project, env, args, docker, compose, sql, identifyDb, locateUpstream, expectedImage, up, down };
}
