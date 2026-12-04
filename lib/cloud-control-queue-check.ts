import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { canonicalizeJson, sha256Hex } from "@agng/cloud-contracts";
import { auditEvents, cloudAdminCommands, cloudExtensionSettings, type Database } from "@agng/db";

import { CloudControlStateError, CloudControlVersionError } from "./cloud-control";

export const CloudControlQueueCheckInputSchema = z
  .object({
    actionVersion: z.literal("agng-local-check-queue-v1"),
    idempotencyKey: z.string().uuid(),
    expectedSettingsVersion: z.number().int().nonnegative(),
    reason: z.string().trim().min(3).max(1_000),
  })
  .strict();

export type CloudControlQueueCheckInput = z.infer<typeof CloudControlQueueCheckInputSchema>;

export async function requestCloudQueueCheck(input: {
  db: Database;
  tenantId: string;
  userId: string;
  request: CloudControlQueueCheckInput;
}): Promise<{ duplicate: boolean; requestSha256: string }> {
  const request = CloudControlQueueCheckInputSchema.parse(input.request);
  const requestSha256 = sha256Hex(canonicalizeJson(request));
  return input.db.transaction(async (transaction) => {
    const owner = await transaction.query.workspaceMembers.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, input.tenantId),
          operators.eq(table.userId, input.userId),
          operators.eq(table.role, "owner"),
        ),
    });
    if (!owner) {
      const error = new Error("Owner access is required.");
      error.name = "AuthorizationError";
      throw error;
    }
    const [settings] = await transaction
      .select()
      .from(cloudExtensionSettings)
      .where(eq(cloudExtensionSettings.tenantId, input.tenantId))
      .limit(1)
      .for("update");
    if (!settings?.extensionEnabled || !settings.bridgeEnabled) {
      throw new CloudControlStateError("The outbound bridge is not enabled.");
    }
    if (settings.rowVersion !== request.expectedSettingsVersion) {
      throw new CloudControlVersionError(request.expectedSettingsVersion, settings.rowVersion);
    }
    const existing = await transaction.query.cloudAdminCommands.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, input.tenantId),
          operators.eq(table.idempotencyKey, request.idempotencyKey),
        ),
    });
    if (existing) {
      if (
        existing.commandKind !== "check_queue" ||
        existing.safeResult.requestSha256 !== requestSha256
      ) {
        throw new CloudControlStateError(
          "The queue-check idempotency key was already used for another action.",
        );
      }
      return { duplicate: true, requestSha256 };
    }
    const requestedAt = new Date();
    const [created] = await transaction
      .insert(cloudAdminCommands)
      .values({
        tenantId: input.tenantId,
        actorUserId: input.userId,
        commandKind: "check_queue",
        targetType: "extension",
        targetId: input.tenantId,
        expectedVersion: request.expectedSettingsVersion,
        commandPayload: {
          actionVersion: request.actionVersion,
          idempotencyKey: request.idempotencyKey,
          expectedSettingsVersion: request.expectedSettingsVersion,
          requestSha256,
          requestedAt: requestedAt.toISOString(),
        },
        reason: request.reason,
        idempotencyKey: request.idempotencyKey,
        status: "acknowledged",
        safeResult: { requestSha256, outcome: "wake_requested" },
        acknowledgedAt: requestedAt,
        sentAt: requestedAt,
        nextAttemptAt: requestedAt,
        createdAt: requestedAt,
        updatedAt: requestedAt,
      })
      .onConflictDoNothing()
      .returning({ id: cloudAdminCommands.id });
    if (!created) {
      throw new CloudControlStateError("A concurrent queue-check request must be retried.");
    }
    await transaction.insert(auditEvents).values({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: "cloud_control.queue_check_requested",
      resourceType: "cloud_bridge",
      resourceId: input.tenantId,
      requestId: request.idempotencyKey,
      details: {
        actionVersion: request.actionVersion,
        requestSha256,
        reason: request.reason,
        expectedSettingsVersion: request.expectedSettingsVersion,
        outboundOnly: true,
      },
    });
    return { duplicate: false, requestSha256 };
  });
}

export async function signalRunningCloudBridge(
  input: {
    lockFile?: string;
    readProcessLock?: (path: string) => Promise<BridgeProcessLockRecord>;
    readProcessCommand?: (pid: number) => Promise<string>;
    signalProcess?: (pid: number, signal: NodeJS.Signals) => void;
  } = {},
): Promise<"signaled" | "not_running"> {
  const lockFile =
    input.lockFile ?? process.env.CLOUD_BRIDGE_LOCK_FILE ?? defaultCloudBridgeLockFile();
  const readProcessLock = input.readProcessLock ?? readVerifiedProcessLock;
  const readProcessCommand = input.readProcessCommand ?? defaultReadProcessCommand;
  const signalProcess =
    input.signalProcess ??
    ((pid, signal) => {
      process.kill(pid, signal);
    });
  let record: BridgeProcessLockRecord;
  try {
    record = await readProcessLock(lockFile);
  } catch (error) {
    if (isCode(error, "ENOENT")) return "not_running";
    throw error;
  }
  if (!isAllowedBridgeEntrypoint(record.entrypoint)) {
    throw new CloudControlStateError("The outbound bridge process identity is invalid.");
  }
  let command: string;
  try {
    command = await readProcessCommand(record.pid);
  } catch (error) {
    if (isCode(error, "ESRCH") || isCode(error, "ENOENT")) return "not_running";
    throw error;
  }
  if (!command.includes("cloud-bridge") || !command.includes("index")) {
    throw new CloudControlStateError("The outbound bridge PID does not match the bridge process.");
  }
  try {
    signalProcess(record.pid, "SIGUSR1");
    return "signaled";
  } catch (error) {
    if (isCode(error, "ESRCH")) return "not_running";
    throw error;
  }
}

interface BridgeProcessLockRecord {
  lockVersion: "agng-cloud-bridge-process-lock-v1";
  pid: number;
  uid: number;
  entrypoint: string;
}

function defaultCloudBridgeLockFile(): string {
  return join(
    homedir(),
    "Library",
    "Application Support",
    "AGNG Corpus Architect",
    "runtime",
    "cloud-bridge.lock",
  );
}

async function readVerifiedProcessLock(path: string): Promise<BridgeProcessLockRecord> {
  if (!isAbsolute(path) || path.includes("\0")) {
    throw new CloudControlStateError("The outbound bridge process lock path is invalid.");
  }
  const directory = await lstat(dirname(path));
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    directory.uid !== currentUid() ||
    (directory.mode & 0o077) !== 0
  ) {
    throw new CloudControlStateError("The outbound bridge runtime directory is not owner-only.");
  }
  const before = await lstat(path);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    before.uid !== currentUid() ||
    (before.mode & 0o777) !== 0o600
  ) {
    throw new CloudControlStateError("The outbound bridge process lock is not owner-only.");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new CloudControlStateError("The outbound bridge process lock changed during read.");
    }
    return parseProcessLock(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

function parseProcessLock(raw: string): BridgeProcessLockRecord {
  const parsed = z
    .object({
      lockVersion: z.literal("agng-cloud-bridge-process-lock-v1"),
      pid: z.number().int().positive(),
      uid: z.number().int().nonnegative(),
      entrypoint: z.string().min(1),
    })
    .strict()
    .safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success || parsed.data.uid !== currentUid() || !isAbsolute(parsed.data.entrypoint)) {
    throw new CloudControlStateError("The outbound bridge process lock is invalid.");
  }
  return parsed.data;
}

async function defaultReadProcessCommand(pid: number): Promise<string> {
  const { stdout } = await promisify(execFile)("/bin/ps", ["-p", String(pid), "-o", "command="]);
  if (!stdout.trim()) {
    const error = new Error("The outbound bridge is not running.") as Error & { code: string };
    error.code = "ESRCH";
    throw error;
  }
  return stdout;
}

function isAllowedBridgeEntrypoint(entrypoint: string): boolean {
  return /\/apps\/cloud-bridge\/(?:src\/index\.ts|dist\/index\.js)$/u.test(entrypoint);
}

function currentUid(): number {
  if (!process.getuid) throw new CloudControlStateError("POSIX process ownership is required.");
  return process.getuid();
}

function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
