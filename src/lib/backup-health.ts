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

async function readHealthFile<T>(file: string, parse: (text: string) => T, missing: T, failed: T): Promise<T> {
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
      return parse(buffer.toString("utf8", 0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? missing : failed;
  }
}

export async function readBackupHealth(): Promise<BackupHealth> {
  const file = (process.env.NODE_ENV !== "production" && process.env.NEXCAL_BACKUP_HEALTH_FILE)
    || "/run/nexcal-health/backup.json";
  return readHealthFile<BackupHealth>(file, parseReport, { ...failed, state: "unknown" }, failed);
}

const maxRestoreAge = 8 * 24 * 60 * 60 * 1000;
const recoveryReport = z.strictObject({
  checkedAt: z.iso.datetime(),
  copy: report.omit({ checkedAt: true }),
  weekly: z.strictObject({
    state: z.enum(["success", "failed", "running", "interrupted", "unknown", "invalid"]),
    at: z.iso.datetime().nullable(),
    lastSuccessAt: z.iso.datetime().nullable(),
    operationsVerified: z.boolean(),
    // Older reports verify desk requests and WhatsApp only.
    midtransVerified: z.boolean().default(false),
  }),
});

type RecoveryHealth = {
  checkedAt: Date | null;
  copy: { state: BackupHealth["state"] | "offline" | "invalid" | "disconnected"; startedAt: Date | null };
  weekly: {
    state: z.infer<typeof recoveryReport>["weekly"]["state"] | "unverified" | "stale" | "offline" | "disconnected";
    at: Date | null;
    lastSuccessAt: Date | null;
    midtransVerified: boolean;
  };
};

function unavailable(state: "unknown" | "invalid" | "disconnected"): RecoveryHealth {
  return { checkedAt: null, copy: { state, startedAt: null },
    weekly: { state, at: null, lastSuccessAt: null, midtransVerified: false } };
}

const delivered = z.union([recoveryReport, z.strictObject({ unavailable: z.literal(true) })]);

function parseRecoveryReport(text: string, now: number): RecoveryHealth {
  const data = delivered.parse(JSON.parse(text));
  if ("unavailable" in data) return unavailable("disconnected");
  const { copy, weekly } = data;
  const checkedAt = new Date(data.checkedAt);
  const startedAt = copy.startedAt ? new Date(copy.startedAt) : null;
  const at = weekly.at ? new Date(weekly.at) : null;
  const lastSuccessAt = weekly.lastSuccessAt ? new Date(weekly.lastSuccessAt) : null;
  const success = weekly.state === "success";
  const noAttempt = weekly.state === "unknown" || weekly.state === "invalid";
  if (+checkedAt > now || (copy.state === "failed") !== (startedAt === null) || (startedAt && startedAt > checkedAt)
    || noAttempt !== (at === null) || (at && at > checkedAt) || (lastSuccessAt && (!at || lastSuccessAt > at))
    || (success ? at?.getTime() !== lastSuccessAt?.getTime() : weekly.operationsVerified || weekly.midtransVerified)) {
    return unavailable("invalid");
  }

  // The transport can stop independently of the backup job and the restore drill.
  const offline = now - +checkedAt > maxAge;
  const copyState = startedAt && now - +startedAt > maxAge ? "stale" : copy.state;
  let restoreState: RecoveryHealth["weekly"]["state"] = weekly.state;
  if (success && at) {
    if (now - +at > maxRestoreAge) restoreState = "stale";
    else if (!weekly.operationsVerified || !weekly.midtransVerified) restoreState = "unverified";
  }
  return {
    checkedAt,
    copy: { state: offline ? "offline" : copyState, startedAt },
    weekly: { state: offline ? "offline" : restoreState, at, lastSuccessAt, midtransVerified: weekly.midtransVerified },
  };
}

export async function readRecoveryHealth(now = Date.now()): Promise<RecoveryHealth> {
  const file = (process.env.NODE_ENV !== "production" && process.env.NEXCAL_RECOVERY_HEALTH_FILE)
    || "/run/nexcal-recovery-health/recovery.json";
  return readHealthFile(file, text => parseRecoveryReport(text, now), unavailable("unknown"), unavailable("invalid"));
}
