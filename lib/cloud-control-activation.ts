import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { canonicalizeJson, sha256Hex, type JsonValue } from "@agng/cloud-contracts";
import { auditEvents, cloudBridgeDevices, cloudExtensionSettings, type Database } from "@agng/db";

const safeIdentifier = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

export const CloudControlActivationInputSchema = z
  .object({
    activationVersion: z.literal("agng-local-cloud-activation-v1"),
    idempotencyKey: z.string().uuid(),
    reason: z.string().trim().min(3).max(1_000),
    expectedSettingsVersion: z.number().int().nonnegative(),
    deviceId: z.string().uuid(),
    expectedDeviceVersion: z.number().int().nonnegative(),
    portalUrl: z.url({ protocol: /^https$/ }).max(2_048),
    deployId: safeIdentifier,
    supabaseProjectRef: z
      .string()
      .trim()
      .regex(/^[a-z0-9]{8,40}$/),
    cloudMigrationTag: safeIdentifier,
    g3EvidenceSha256: sha256,
    g4EvidenceSha256: sha256,
    g5EvidenceSha256: sha256,
  })
  .strict()
  .superRefine((input, context) => {
    const url = new URL(input.portalUrl);
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      context.addIssue({
        code: "custom",
        path: ["portalUrl"],
        message: "Portal URL must be an exact HTTPS origin.",
      });
    }
  });

export type CloudControlActivationInput = z.infer<typeof CloudControlActivationInputSchema>;

export interface CloudControlActivationResult {
  activated: true;
  duplicate: boolean;
  settingsRowVersion: number;
  deviceId: string;
}

export async function activateLocalCloudBridge(input: {
  db: Database;
  tenantId: string;
  userId: string;
  activation: CloudControlActivationInput;
}): Promise<CloudControlActivationResult> {
  const activation = CloudControlActivationInputSchema.parse(input.activation);
  const requestSha256 = activationRequestSha256(activation);
  return input.db.transaction(async (transaction) => {
    const [settings] = await transaction
      .select()
      .from(cloudExtensionSettings)
      .where(eq(cloudExtensionSettings.tenantId, input.tenantId))
      .limit(1)
      .for("update");
    if (!settings) throw new CloudActivationStateError("Local Cloud Control is not initialized.");

    const existingReceipt = await transaction.query.auditEvents.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, input.tenantId),
          operators.eq(table.action, "cloud_control.bridge_activated"),
          operators.eq(table.requestId, activation.idempotencyKey),
        ),
    });
    if (existingReceipt) {
      assertActivationReceipt(existingReceipt.details, requestSha256);
      const rowVersion = readNonNegativeInteger(
        existingReceipt.details.settingsRowVersion,
        "activation receipt row version",
      );
      return {
        activated: true,
        duplicate: true,
        settingsRowVersion: rowVersion,
        deviceId: activation.deviceId,
      };
    }

    if (settings.rowVersion !== activation.expectedSettingsVersion) {
      throw new CloudActivationVersionError(
        "settings",
        activation.expectedSettingsVersion,
        settings.rowVersion,
      );
    }
    const [device] = await transaction
      .select()
      .from(cloudBridgeDevices)
      .where(
        and(
          eq(cloudBridgeDevices.tenantId, input.tenantId),
          eq(cloudBridgeDevices.deviceId, activation.deviceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!device) throw new CloudActivationStateError("The paired local bridge device is missing.");
    if (device.rowVersion !== activation.expectedDeviceVersion) {
      throw new CloudActivationVersionError(
        "device",
        activation.expectedDeviceVersion,
        device.rowVersion,
      );
    }
    assertActivationDevice(device, settings.protocolVersion);

    const expectedBefore = {
      extensionEnabled: settings.extensionEnabled,
      bridgeEnabled: settings.bridgeEnabled,
      intakePaused: settings.intakePaused,
      maintenanceReadOnly: settings.maintenanceReadOnly,
      providerSpendPaused: settings.providerSpendPaused,
      bridgeStatus: settings.bridgeStatus,
      stationStatus: settings.stationStatus,
      protocolVersion: settings.protocolVersion,
      settingsRowVersion: settings.rowVersion,
      deviceId: device.deviceId,
      deviceKeyVersion: device.keyVersion,
      deviceRowVersion: device.rowVersion,
      devicePublicKeyFingerprint: device.publicKeyFingerprint,
    } satisfies JsonValue;
    const intendedAfter = {
      extensionEnabled: true,
      bridgeEnabled: true,
      intakePaused: true,
      maintenanceReadOnly: true,
      providerSpendPaused: true,
      bridgeStatus: "offline",
      stationStatus: "offline",
      portalUrl: activation.portalUrl,
      deployId: activation.deployId,
      supabaseProjectRef: activation.supabaseProjectRef,
      cloudMigrationTag: activation.cloudMigrationTag,
      g3EvidenceSha256: activation.g3EvidenceSha256,
      g4EvidenceSha256: activation.g4EvidenceSha256,
      g5EvidenceSha256: activation.g5EvidenceSha256,
    } satisfies JsonValue;
    const nextRowVersion = settings.rowVersion + 1;
    await transaction
      .update(cloudExtensionSettings)
      .set({
        extensionEnabled: true,
        bridgeEnabled: true,
        intakePaused: true,
        maintenanceReadOnly: true,
        providerSpendPaused: true,
        bridgeStatus: "offline",
        stationStatus: "offline",
        netlifySiteUrl: activation.portalUrl,
        netlifyDeployId: activation.deployId,
        supabaseProjectRef: activation.supabaseProjectRef,
        cloudMigrationTag: activation.cloudMigrationTag,
        rowVersion: nextRowVersion,
        updatedByUserId: input.userId,
        updatedAt: new Date(),
      })
      .where(eq(cloudExtensionSettings.tenantId, input.tenantId));
    await transaction.insert(auditEvents).values({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: "cloud_control.bridge_activated",
      resourceType: "cloud_bridge_device",
      resourceId: device.deviceId,
      requestId: activation.idempotencyKey,
      details: {
        activationVersion: activation.activationVersion,
        requestSha256,
        reason: activation.reason,
        expectedBeforeSha256: sha256Hex(canonicalizeJson(expectedBefore)),
        intendedAfterSha256: sha256Hex(canonicalizeJson(intendedAfter)),
        g3EvidenceSha256: activation.g3EvidenceSha256,
        g4EvidenceSha256: activation.g4EvidenceSha256,
        g5EvidenceSha256: activation.g5EvidenceSha256,
        settingsRowVersion: nextRowVersion,
        deviceRowVersion: device.rowVersion,
        deployId: activation.deployId,
        supabaseProjectRef: activation.supabaseProjectRef,
        cloudMigrationTag: activation.cloudMigrationTag,
      },
    });
    return {
      activated: true,
      duplicate: false,
      settingsRowVersion: nextRowVersion,
      deviceId: device.deviceId,
    };
  });
}

export function activationRequestSha256(input: CloudControlActivationInput): string {
  return sha256Hex(canonicalizeJson(CloudControlActivationInputSchema.parse(input)));
}

export function assertActivationReceipt(
  details: Record<string, unknown>,
  requestSha256: string,
): void {
  if (details.requestSha256 !== requestSha256) {
    throw new CloudActivationStateError(
      "The activation idempotency key was already used for different activation evidence.",
    );
  }
}

function assertActivationDevice(
  device: typeof cloudBridgeDevices.$inferSelect,
  protocolVersion: string,
): void {
  if (
    !device.pairedAt ||
    device.revokedAt ||
    device.unpairedAt ||
    !["offline", "online", "paused", "degraded"].includes(device.status) ||
    device.protocolVersion !== protocolVersion
  ) {
    throw new CloudActivationStateError(
      "The local bridge device is not an active, protocol-compatible paired device.",
    );
  }
}

function readNonNegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new CloudActivationStateError(`The ${label} is invalid.`);
  }
  return value as number;
}

export class CloudActivationStateError extends Error {
  readonly status = 409;
  readonly expose = true;
  constructor(message: string) {
    super(message);
    this.name = "CloudActivationStateError";
  }
}

export class CloudActivationVersionError extends CloudActivationStateError {
  constructor(target: string, expected: number, current: number) {
    super(
      `The ${target} changed (expected version ${expected}, current version ${current}). Refresh before activating.`,
    );
    this.name = "CloudActivationVersionError";
  }
}
