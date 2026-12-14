import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";

export type BackupHealth = {
  state: "ok" | "unknown" | "stale" | "failed";
  checkedAt: Date | null;
  startedAt: Date | null;
};

const maxSize = 1024;
const maxAge = 26 * 60 * 60 * 1000;
const report = z.strictObject({
  state: z.enum(["ok", "stale", "failed"]),
  checkedAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
});

const failed: BackupHealth = { state: "failed", checkedAt: null, startedAt: null };

function parseReport(text: string): BackupHealth {
  const data = report.parse(JSON.parse(text));
  const checkedAt = new Date(data.checkedAt);
  const now = Date.now();
  if (!Number.isFinite(checkedAt.getTime()) || checkedAt.getTime() > now) return failed;
  if (data.state === "failed") return data.startedAt === null ? { ...failed, checkedAt } : failed;
  if (!data.startedAt) return failed;
  const startedAt = new Date(data.startedAt);
  if (!Number.isFinite(startedAt.getTime()) || startedAt > checkedAt) return failed;

  // Re-evaluate on every read, including when the reporting job stops.
  const stale = data.state === "stale" || now - startedAt.getTime() > maxAge;
  return { state: stale ? "stale" : "ok", checkedAt, startedAt };
}

export async function readBackupHealth(): Promise<BackupHealth> {
  const file = (process.env.NODE_ENV !== "production" && process.env.NEXCAL_BACKUP_HEALTH_FILE)
    || "/run/nexcal-health/backup.json";
  if (!isAbsolute(file)) return failed;

  try {
    // Do not follow links, block on pipes or load unbounded files from the mount.
    const info = await lstat(file);
    if (!info.isFile() || info.size > maxSize) return failed;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const buffer = Buffer.alloc(maxSize + 1);
    try {
      if (!(await handle.stat()).isFile()) return failed;
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > maxSize) return failed;
      return parseReport(buffer.toString("utf8", 0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { ...failed, state: "unknown" } : failed;
  }
}
