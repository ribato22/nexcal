import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

const postgresImage = "postgres:16-alpine";

export function freshDatabase(t: TestContext, role: string) {
  const name = `nexcal-drill-${role}-${randomUUID()}`;
  const password = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), "nexcal-drill-compose-"));
  const file = join(dir, "docker-compose.prod.yml").replaceAll("\\", "/");
  const env = { ...process.env, COMPOSE_PROJECT_NAME: name, COMPOSE_FILE: "", POSTGRES_PASSWORD: password, MSYS_NO_PATHCONV: "1" };
  const options = ["-p", name, "-f", file];
  const compose = (...args: string[]) =>
    execFileSync("docker", ["compose", ...options, ...args], { encoding: "utf8", env }).trim();
  const dbService = {
    image: postgresImage,
    environment: { POSTGRES_USER: role, POSTGRES_DB: role, POSTGRES_PASSWORD: "${POSTGRES_PASSWORD:?}" },
    ports: ["127.0.0.1::5432"],
    tmpfs: ["/var/lib/postgresql/data"],
    healthcheck: {
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", role, "-d", role],
      interval: "1s", timeout: "2s", retries: 60,
    },
  };
  writeFileSync(file, JSON.stringify({ services: { db: dbService } }));
  t.after(() => {
    try { compose("down", "--volumes"); }
    finally { rmSync(file); rmdirSync(dir); }
  });
  compose("up", "-d", "--wait", "--wait-timeout", "70");
  const port = compose("port", "db", "5432").split(":").pop();
  return {
    name: compose("ps", "-q", "db"), role, env, file, options,
    url: `postgresql://${role}:${password}@127.0.0.1:${port}/${role}`,
  };
}

export function migrate(url: string, action: "deploy" | "status") {
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", action], {
    env: { ...process.env, DATABASE_URL: url },
  });
}
