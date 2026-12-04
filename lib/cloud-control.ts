import { randomUUID } from "node:crypto";

import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import {
  ControlSnapshotProjectionSchema,
  OwnerControlCommandSchema,
  ProcessingProfileDefinitionSchema,
  QuotaDefinitionSchema,
  SourceReleaseDefinitionSchema,
  canonicalProcessingProfileDefinition,
  canonicalQuotaDefinition,
  canonicalSourceReleaseDefinition,
  canonicalizeJson,
  sha256Hex,
  type JsonValue,
  type OwnerControlCommand,
} from "@agng/cloud-contracts";
import {
  auditEvents,
  cloudAdminCommands,
  cloudBridgeDevices,
  cloudDeliveryOutbox,
  cloudDeletionReconciliations,
  cloudExtensionSettings,
  cloudImportedUploads,
  cloudJobMappings,
  cloudMemberMappings,
  cloudProcessingProfiles,
  cloudProviderExecutionAuthorizations,
  cloudSourceReleases,
  type Database,
} from "@agng/db";

const baseInput = {
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().trim().min(3).max(1_000),
  idempotencyKey: z.string().uuid(),
} as const;
const memberCommand = <const T extends readonly [string, ...string[]]>(kinds: T) =>
  z.object({ ...baseInput, commandKind: z.enum(kinds), memberId: z.string().uuid() }).strict();
const jobCommand = <const T extends readonly [string, ...string[]]>(kinds: T) =>
  z.object({ ...baseInput, commandKind: z.enum(kinds), jobId: z.string().uuid() }).strict();

export const CloudControlCommandInputSchema = z
  .discriminatedUnion("commandKind", [
    z
      .object({
        ...baseInput,
        commandKind: z.literal("set_member_status"),
        memberId: z.string().uuid(),
        targetStatus: z.enum(["active", "suspended"]),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("publish_quota_definition"),
        definition: QuotaDefinitionSchema,
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("publish_profile_definition"),
        definition: ProcessingProfileDefinitionSchema,
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("publish_source_release_definition"),
        definition: SourceReleaseDefinitionSchema,
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("assign_quota_profile"),
        memberId: z.string().uuid(),
        quotaProfileId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("set_global_intake"),
        intakeState: z.enum(["active", "paused", "maintenance", "read_only"]),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.enum(["revoke_device", "begin_device_rotation", "unpair_device"]),
        targetDeviceId: z.string().uuid(),
        expectedKeyVersion: z.number().int().positive(),
      })
      .strict(),
    jobCommand(["reconcile_job", "retry_delivery", "cancel_job", "retry_job"]),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("pair_station"),
        enrollmentId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("re_pair_station"),
        targetDeviceId: z.string().uuid(),
        expectedKeyVersion: z.number().int().positive(),
      })
      .strict(),
    memberCommand(["reject_member", "reactivate_member", "revoke_member"]),
    z
      .object({
        ...baseInput,
        commandKind: z.enum(["publish_profile", "revoke_profile"]),
        processingProfileId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.enum(["publish_source_release", "revoke_source_release"]),
        sourceReleaseId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("inspect_bounded_audit"),
        targetKind: z.enum(["member", "upload", "job", "artifact", "device", "deletion"]),
        targetId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.enum(["quarantine_upload", "release_upload", "delete_upload"]),
        uploadId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.enum(["pause_provider_spend", "resume_provider_spend"]),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("resolve_provider_uncertainty"),
        providerAuthorizationId: z.string().uuid(),
        jobId: z.string().uuid(),
        resolutionBasis: z.enum(["exact_provider_dashboard", "conservative_maximum"]),
        inputTokens: z.number().int().nonnegative().nullable(),
        outputTokens: z.number().int().nonnegative().nullable(),
        totalTokens: z.number().int().nonnegative().nullable(),
        accountedMicrousd: z.number().int().nonnegative().nullable(),
        resolutionEvidenceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("export_member_data"),
        memberId: z.string().uuid(),
        exportFormat: z.literal("agng-member-export-v1"),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("initiate_account_deletion"),
        memberId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.enum(["reconcile_cleanup", "reconcile_delivery", "reconcile_deletion"]),
        targetId: z.string().uuid(),
      })
      .strict(),
    z
      .object({
        ...baseInput,
        commandKind: z.literal("retry_deletion"),
        deletionId: z.string().uuid(),
      })
      .strict(),
  ])
  .superRefine((command, context) => {
    let actual: string | undefined;
    let expected: string | undefined;
    if (command.commandKind === "publish_quota_definition") {
      actual = sha256Hex(canonicalQuotaDefinition(command.definition));
      expected = command.definition.definitionChecksum;
    } else if (command.commandKind === "publish_profile_definition") {
      actual = sha256Hex(canonicalProcessingProfileDefinition(command.definition));
      expected = command.definition.definitionChecksum;
    } else if (command.commandKind === "publish_source_release_definition") {
      actual = sha256Hex(canonicalSourceReleaseDefinition(command.definition));
      expected = command.definition.definitionChecksum;
    }
    if (actual !== undefined && actual !== expected) {
      context.addIssue({
        code: "custom",
        path: ["definition", "definitionChecksum"],
        message: "Definition checksum does not match the exact typed definition",
      });
    }
  });

export type CloudControlCommandInput = z.infer<typeof CloudControlCommandInputSchema>;

export const CloudControlCommandReceiptSchema = z
  .object({
    receiptVersion: z.literal("agng-local-cloud-command-receipt-v1"),
    commandId: z.string().uuid(),
    commandKind: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
    duplicate: z.boolean(),
  })
  .strict();

export type CloudControlCommandReceipt = z.infer<typeof CloudControlCommandReceiptSchema>;

export interface CloudControlCommandResponse {
  receipt: CloudControlCommandReceipt;
  snapshot: CloudControlSnapshot;
}

export interface CloudControlSnapshot {
  extension: {
    enabled: boolean;
    intakePaused: boolean;
    maintenanceReadOnly: boolean;
    providerSpendPaused: boolean;
    bridgeEnabled: boolean;
    bridgeStatus:
      | "disabled"
      | "unpaired"
      | "online"
      | "offline"
      | "paused"
      | "degraded"
      | "incompatible_protocol"
      | "revoked";
    stationStatus: "online" | "offline" | "paused" | "degraded" | "incompatible_protocol";
    protocolVersion: string;
    authoritativeControlRowVersion: number;
    rowVersion: number;
  };
  deployment: {
    siteUrl?: string;
    deployId?: string;
    identityRegistrationMode: "invite_only" | "open";
    supabaseProjectRef?: string;
    cloudMigrationTag?: string;
  };
  activity: {
    members: Record<string, number>;
    jobs: Record<string, number>;
    pendingDeliveries: number;
    retryableDeliveries: number;
    terminalDeliveries: number;
    pendingDeletions: number;
    failedDeletions: number;
    pendingCommands: number;
    failedCommands: number;
    activeProfiles: number;
    activeSourceReleases: number;
  };
  queue: {
    oldestQueuedAt?: string;
    oldestQueuedAgeSeconds: number;
    activeLeases: number;
    maximumDeliveryAttempts: number;
  };
  device: {
    deviceId?: string;
    keyVersion?: number;
    publicKeyFingerprint?: string;
    buildIdentity?: string;
    protocolVersion?: string;
    status?: string;
    rowVersion?: number;
    lastHeartbeatAt?: string;
    lastClaimAt?: string;
    lastDeliveryAt?: string;
  };
  watermarks: { netlifyCredits: number; database: number; storage: number; egress: number };
  heartbeat: {
    lastSigned?: string;
    lastClaim?: string;
    lastDelivery?: string;
    lastCommand?: string;
  };
  providerAllowanceMicrousd: number;
  resources: {
    members: Array<{
      memberId: string;
      status: string;
      rowVersion: number;
      quotaProfileVersion?: string;
      providerAllowanceMicrousd: number;
    }>;
    jobs: Array<{
      jobId: string;
      requestKind: string;
      status: string;
      rowVersion: number;
      leaseExpiresAt: string;
    }>;
    uploads: Array<{ uploadId: string; status: string; rowVersion: number }>;
    profiles: Array<{
      profileId: string;
      name: string;
      version: number;
      status: string;
      rowVersion: number;
    }>;
    sourceReleases: Array<{
      sourceReleaseId: string;
      version: number;
      status: string;
      rowVersion: number;
    }>;
    deliveries: Array<{ deliveryId: string; status: string; rowVersion: number }>;
    deletions: Array<{ deletionId: string; status: string; rowVersion: number }>;
    providerUncertaintyIncidents: Array<{
      jobId: string;
      jobStatus: string;
      jobRowVersion: number;
      providerAuthorizationId: string;
      uncertaintyReason: string;
      uncertaintyEvidenceSha256: string;
      uncertaintyReceiptSha256: string;
      uncertaintyRecordedAt: string;
      maximumInputTokens: number;
      maximumOutputTokens: number;
      maximumTotalTokens: number;
      maximumMicrousd: number;
      resolutionState: "awaiting_owner_resolution";
      resolutionCommand?: {
        commandId: string;
        status: "pending" | "sent";
        attemptCount: number;
        nextAttemptAt: string;
      };
    }>;
  };
  testOnlyAdapter: boolean;
}

const disabledExtension: CloudControlSnapshot["extension"] = {
  enabled: false,
  intakePaused: true,
  maintenanceReadOnly: true,
  providerSpendPaused: true,
  bridgeEnabled: false,
  bridgeStatus: "disabled",
  stationStatus: "offline",
  protocolVersion: "1.0.0",
  authoritativeControlRowVersion: 0,
  rowVersion: 0,
};

export function mockCloudControlSnapshot(): CloudControlSnapshot {
  return {
    extension: disabledExtension,
    deployment: { identityRegistrationMode: "invite_only" },
    activity: {
      members: {},
      jobs: {},
      pendingDeliveries: 0,
      retryableDeliveries: 0,
      terminalDeliveries: 0,
      pendingDeletions: 0,
      failedDeletions: 0,
      pendingCommands: 0,
      failedCommands: 0,
      activeProfiles: 0,
      activeSourceReleases: 0,
    },
    queue: { oldestQueuedAgeSeconds: 0, activeLeases: 0, maximumDeliveryAttempts: 0 },
    device: {},
    watermarks: { netlifyCredits: 0, database: 0, storage: 0, egress: 0 },
    heartbeat: {},
    providerAllowanceMicrousd: 0,
    resources: {
      members: [],
      jobs: [],
      uploads: [],
      profiles: [],
      sourceReleases: [],
      deliveries: [],
      deletions: [],
      providerUncertaintyIncidents: [],
    },
    testOnlyAdapter: true,
  };
}

export async function loadCloudControlSnapshot(
  db: Database,
  tenantId: string,
): Promise<CloudControlSnapshot> {
  const [
    settingsRows,
    memberGroups,
    jobGroups,
    metricsRows,
    allowanceRows,
    deviceRows,
    memberRows,
    jobRows,
    profileRows,
    sourceReleaseRows,
    deliveryRows,
    deletionRows,
    providerUncertaintyRows,
    providerUncertaintyCommandRows,
  ] = await Promise.all([
    db
      .select()
      .from(cloudExtensionSettings)
      .where(eq(cloudExtensionSettings.tenantId, tenantId))
      .limit(1),
    db
      .select({ status: cloudMemberMappings.accountStatus, count: sql<number>`count(*)::int` })
      .from(cloudMemberMappings)
      .where(eq(cloudMemberMappings.tenantId, tenantId))
      .groupBy(cloudMemberMappings.accountStatus),
    db
      .select({ status: cloudJobMappings.status, count: sql<number>`count(*)::int` })
      .from(cloudJobMappings)
      .where(eq(cloudJobMappings.tenantId, tenantId))
      .groupBy(cloudJobMappings.status),
    db
      .select({
        pendingDeliveries: sql<number>`(SELECT count(*)::int FROM cloud_delivery_outbox WHERE tenant_id = ${tenantId}::uuid AND status IN ('pending','retryable','delivering'))`,
        retryableDeliveries: sql<number>`(SELECT count(*)::int FROM cloud_delivery_outbox WHERE tenant_id = ${tenantId}::uuid AND status = 'retryable')`,
        terminalDeliveries: sql<number>`(SELECT count(*)::int FROM cloud_delivery_outbox WHERE tenant_id = ${tenantId}::uuid AND status = 'failed_terminal')`,
        maximumDeliveryAttempts: sql<number>`(SELECT coalesce(max(attempt_count),0)::int FROM cloud_delivery_outbox WHERE tenant_id = ${tenantId}::uuid)`,
        pendingDeletions: sql<number>`(SELECT count(*)::int FROM cloud_deletion_reconciliations WHERE tenant_id = ${tenantId}::uuid AND completed_at IS NULL)`,
        failedDeletions: sql<number>`(SELECT count(*)::int FROM cloud_deletion_reconciliations WHERE tenant_id = ${tenantId}::uuid AND completed_at IS NULL AND (local_phase='failed' OR storage_phase='failed' OR cloud_phase='failed'))`,
        pendingCommands: sql<number>`(SELECT count(*)::int FROM cloud_admin_commands WHERE tenant_id = ${tenantId}::uuid AND status IN ('pending','sent'))`,
        failedCommands: sql<number>`(SELECT count(*)::int FROM cloud_admin_commands WHERE tenant_id = ${tenantId}::uuid AND status = 'failed')`,
        activeProfiles: sql<number>`(SELECT count(*)::int FROM cloud_processing_profiles WHERE tenant_id = ${tenantId}::uuid AND status = 'active')`,
        activeSourceReleases: sql<number>`(SELECT count(*)::int FROM cloud_source_releases WHERE tenant_id = ${tenantId}::uuid AND status = 'active')`,
        activeLeases: sql<number>`(SELECT count(*)::int FROM cloud_job_mappings WHERE tenant_id = ${tenantId}::uuid AND lease_expires_at > now() AND status IN ('accepted_local','queued_local','running_local','result_pending_delivery'))`,
        oldestQueuedAt: sql<Date | null>`(SELECT min(created_at) FROM cloud_job_mappings WHERE tenant_id = ${tenantId}::uuid AND status IN ('received','queued_local'))`,
      })
      .from(cloudExtensionSettings)
      .where(eq(cloudExtensionSettings.tenantId, tenantId)),
    db
      .select({
        allowance: sql<number>`coalesce(sum(${cloudMemberMappings.providerAllowanceMicrousd}),0)::bigint`,
      })
      .from(cloudMemberMappings)
      .where(eq(cloudMemberMappings.tenantId, tenantId)),
    db
      .select()
      .from(cloudBridgeDevices)
      .where(eq(cloudBridgeDevices.tenantId, tenantId))
      .orderBy(sql`${cloudBridgeDevices.updatedAt} DESC`)
      .limit(1),
    db
      .select({
        memberId: cloudMemberMappings.cloudMemberId,
        status: cloudMemberMappings.accountStatus,
        rowVersion: cloudMemberMappings.rowVersion,
        quotaProfileVersion: cloudMemberMappings.quotaProfileVersion,
        providerAllowanceMicrousd: cloudMemberMappings.providerAllowanceMicrousd,
      })
      .from(cloudMemberMappings)
      .where(eq(cloudMemberMappings.tenantId, tenantId))
      .orderBy(desc(cloudMemberMappings.updatedAt))
      .limit(50),
    db
      .select({
        jobId: cloudJobMappings.cloudJobId,
        requestKind: cloudJobMappings.requestKind,
        status: cloudJobMappings.status,
        rowVersion: cloudJobMappings.leaseRowVersion,
        leaseExpiresAt: cloudJobMappings.leaseExpiresAt,
      })
      .from(cloudJobMappings)
      .where(eq(cloudJobMappings.tenantId, tenantId))
      .orderBy(desc(cloudJobMappings.updatedAt))
      .limit(50),
    db
      .select({
        profileId: cloudProcessingProfiles.publicProfileId,
        name: cloudProcessingProfiles.name,
        version: cloudProcessingProfiles.version,
        status: cloudProcessingProfiles.status,
        rowVersion: cloudProcessingProfiles.rowVersion,
      })
      .from(cloudProcessingProfiles)
      .where(eq(cloudProcessingProfiles.tenantId, tenantId))
      .orderBy(desc(cloudProcessingProfiles.createdAt))
      .limit(50),
    db
      .select({
        sourceReleaseId: cloudSourceReleases.publicReleaseId,
        version: cloudSourceReleases.version,
        status: cloudSourceReleases.status,
        rowVersion: cloudSourceReleases.rowVersion,
      })
      .from(cloudSourceReleases)
      .where(eq(cloudSourceReleases.tenantId, tenantId))
      .orderBy(desc(cloudSourceReleases.createdAt))
      .limit(50),
    db
      .select({
        deliveryId: cloudDeliveryOutbox.id,
        status: cloudDeliveryOutbox.status,
        rowVersion: cloudDeliveryOutbox.rowVersion,
      })
      .from(cloudDeliveryOutbox)
      .where(eq(cloudDeliveryOutbox.tenantId, tenantId))
      .orderBy(desc(cloudDeliveryOutbox.createdAt))
      .limit(50),
    db
      .select({
        deletionId: cloudDeletionReconciliations.cloudRequestId,
        localPhase: cloudDeletionReconciliations.localPhase,
        cloudPhase: cloudDeletionReconciliations.cloudPhase,
        storagePhase: cloudDeletionReconciliations.storagePhase,
        completedAt: cloudDeletionReconciliations.completedAt,
        rowVersion: cloudDeletionReconciliations.rowVersion,
      })
      .from(cloudDeletionReconciliations)
      .where(eq(cloudDeletionReconciliations.tenantId, tenantId))
      .orderBy(desc(cloudDeletionReconciliations.updatedAt))
      .limit(50),
    db
      .select({
        jobId: cloudJobMappings.cloudJobId,
        jobStatus: cloudJobMappings.status,
        jobRowVersion: cloudJobMappings.leaseRowVersion,
        providerAuthorizationId: cloudProviderExecutionAuthorizations.providerAuthorizationId,
        uncertaintyReason: cloudProviderExecutionAuthorizations.uncertaintyReason,
        uncertaintyEvidenceSha256: cloudProviderExecutionAuthorizations.uncertaintyEvidenceSha256,
        uncertaintyReceiptSha256: cloudProviderExecutionAuthorizations.uncertaintyReceiptSha256,
        uncertaintyRecordedAt: cloudProviderExecutionAuthorizations.uncertaintyRecordedAt,
        maximumInputTokens: cloudProviderExecutionAuthorizations.maximumInputTokens,
        maximumOutputTokens: cloudProviderExecutionAuthorizations.maximumOutputTokens,
        maximumTotalTokens: cloudProviderExecutionAuthorizations.maximumTotalTokens,
        maximumMicrousd: cloudProviderExecutionAuthorizations.maximumMicrousd,
      })
      .from(cloudProviderExecutionAuthorizations)
      .innerJoin(
        cloudJobMappings,
        and(
          eq(cloudJobMappings.tenantId, cloudProviderExecutionAuthorizations.tenantId),
          eq(cloudJobMappings.id, cloudProviderExecutionAuthorizations.cloudJobMappingId),
        ),
      )
      .where(
        and(
          eq(cloudProviderExecutionAuthorizations.tenantId, tenantId),
          eq(cloudProviderExecutionAuthorizations.status, "uncertain"),
          isNotNull(cloudProviderExecutionAuthorizations.providerAuthorizationId),
          isNotNull(cloudProviderExecutionAuthorizations.uncertaintyReason),
          isNotNull(cloudProviderExecutionAuthorizations.uncertaintyEvidenceSha256),
          isNotNull(cloudProviderExecutionAuthorizations.uncertaintyReceiptSha256),
          isNotNull(cloudProviderExecutionAuthorizations.uncertaintyRecordedAt),
        ),
      )
      .orderBy(desc(cloudProviderExecutionAuthorizations.uncertaintyRecordedAt))
      .limit(50),
    db
      .select({
        commandId: cloudAdminCommands.id,
        status: cloudAdminCommands.status,
        attemptCount: cloudAdminCommands.attemptCount,
        nextAttemptAt: cloudAdminCommands.nextAttemptAt,
        commandPayload: cloudAdminCommands.commandPayload,
      })
      .from(cloudAdminCommands)
      .where(
        and(
          eq(cloudAdminCommands.tenantId, tenantId),
          eq(cloudAdminCommands.commandKind, "resolve_provider_uncertainty"),
          inArray(cloudAdminCommands.status, ["pending", "sent"]),
        ),
      )
      .orderBy(desc(cloudAdminCommands.updatedAt))
      .limit(50),
  ]);
  const settings = settingsRows[0];
  const metrics = metricsRows[0];
  const device = deviceRows[0];
  const mirroredSnapshot = ControlSnapshotProjectionSchema.safeParse(settings?.controlSnapshot);
  const oldestQueuedAt = metrics?.oldestQueuedAt ?? undefined;
  const uncertaintyCommandByIncident = new Map<
    string,
    {
      commandId: string;
      status: "pending" | "sent";
      attemptCount: number;
      nextAttemptAt: string;
    }
  >();
  for (const row of providerUncertaintyCommandRows) {
    const parsed = OwnerControlCommandSchema.safeParse(row.commandPayload);
    if (
      !parsed.success ||
      parsed.data.commandKind !== "resolve_provider_uncertainty" ||
      (row.status !== "pending" && row.status !== "sent")
    ) {
      continue;
    }
    const key = `${parsed.data.jobId}:${parsed.data.providerAuthorizationId}`;
    if (!uncertaintyCommandByIncident.has(key)) {
      uncertaintyCommandByIncident.set(key, {
        commandId: row.commandId,
        status: row.status,
        attemptCount: row.attemptCount,
        nextAttemptAt: row.nextAttemptAt.toISOString(),
      });
    }
  }
  return {
    extension: settings
      ? {
          enabled: settings.extensionEnabled,
          intakePaused: settings.intakePaused,
          maintenanceReadOnly: settings.maintenanceReadOnly,
          providerSpendPaused: settings.providerSpendPaused,
          bridgeEnabled: settings.bridgeEnabled,
          bridgeStatus: settings.bridgeStatus,
          stationStatus:
            settings.stationStatus as CloudControlSnapshot["extension"]["stationStatus"],
          protocolVersion: settings.protocolVersion,
          authoritativeControlRowVersion: settings.authoritativeControlRowVersion,
          rowVersion: settings.rowVersion,
        }
      : disabledExtension,
    deployment: {
      identityRegistrationMode:
        settings?.identityRegistrationMode === "open" ? "open" : "invite_only",
      ...(settings?.netlifySiteUrl ? { siteUrl: settings.netlifySiteUrl } : {}),
      ...(settings?.netlifyDeployId ? { deployId: settings.netlifyDeployId } : {}),
      ...(settings?.supabaseProjectRef ? { supabaseProjectRef: settings.supabaseProjectRef } : {}),
      ...(settings?.cloudMigrationTag ? { cloudMigrationTag: settings.cloudMigrationTag } : {}),
    },
    activity: {
      members: Object.fromEntries(memberGroups.map((r) => [r.status, r.count])),
      jobs: Object.fromEntries(jobGroups.map((r) => [r.status, r.count])),
      pendingDeliveries: metrics?.pendingDeliveries ?? 0,
      retryableDeliveries: metrics?.retryableDeliveries ?? 0,
      terminalDeliveries: metrics?.terminalDeliveries ?? 0,
      pendingDeletions: metrics?.pendingDeletions ?? 0,
      failedDeletions: metrics?.failedDeletions ?? 0,
      pendingCommands: metrics?.pendingCommands ?? 0,
      failedCommands: metrics?.failedCommands ?? 0,
      activeProfiles: metrics?.activeProfiles ?? 0,
      activeSourceReleases: metrics?.activeSourceReleases ?? 0,
    },
    queue: {
      ...(oldestQueuedAt ? { oldestQueuedAt: oldestQueuedAt.toISOString() } : {}),
      oldestQueuedAgeSeconds: oldestQueuedAt
        ? Math.max(0, Math.floor((Date.now() - oldestQueuedAt.getTime()) / 1000))
        : 0,
      activeLeases: metrics?.activeLeases ?? 0,
      maximumDeliveryAttempts: metrics?.maximumDeliveryAttempts ?? 0,
    },
    device: device
      ? {
          deviceId: device.deviceId,
          keyVersion: device.keyVersion,
          publicKeyFingerprint: device.publicKeyFingerprint,
          buildIdentity: device.buildIdentity,
          protocolVersion: device.protocolVersion,
          status: device.status,
          rowVersion: device.rowVersion,
          ...(device.lastHeartbeatAt
            ? { lastHeartbeatAt: device.lastHeartbeatAt.toISOString() }
            : {}),
          ...(device.lastClaimAt ? { lastClaimAt: device.lastClaimAt.toISOString() } : {}),
          ...(device.lastDeliveryAt ? { lastDeliveryAt: device.lastDeliveryAt.toISOString() } : {}),
        }
      : {},
    watermarks: {
      netlifyCredits: settings?.netlifyCreditPercent ?? 0,
      database: settings?.databaseWatermarkPercent ?? 0,
      storage: settings?.storageWatermarkPercent ?? 0,
      egress: settings?.egressWatermarkPercent ?? 0,
    },
    heartbeat: {
      ...(settings?.lastSignedHeartbeatAt
        ? { lastSigned: settings.lastSignedHeartbeatAt.toISOString() }
        : {}),
      ...(settings?.lastSuccessfulClaimAt
        ? { lastClaim: settings.lastSuccessfulClaimAt.toISOString() }
        : {}),
      ...(settings?.lastSuccessfulDeliveryAt
        ? { lastDelivery: settings.lastSuccessfulDeliveryAt.toISOString() }
        : {}),
      ...(settings?.lastCommandReconciledAt
        ? { lastCommand: settings.lastCommandReconciledAt.toISOString() }
        : {}),
    },
    providerAllowanceMicrousd: allowanceRows[0]?.allowance ?? 0,
    resources: {
      members: memberRows.map((row) => ({
        memberId: row.memberId,
        status: row.status,
        rowVersion: row.rowVersion,
        ...(row.quotaProfileVersion ? { quotaProfileVersion: row.quotaProfileVersion } : {}),
        providerAllowanceMicrousd: row.providerAllowanceMicrousd,
      })),
      jobs: jobRows.map((row) => ({
        jobId: row.jobId,
        requestKind: row.requestKind,
        status: row.status,
        rowVersion: row.rowVersion,
        leaseExpiresAt: row.leaseExpiresAt.toISOString(),
      })),
      uploads: mirroredSnapshot.success
        ? mirroredSnapshot.data.uploads.map((row) => ({
            uploadId: row.id,
            status: row.state,
            rowVersion: row.rowVersion,
          }))
        : [],
      profiles: profileRows,
      sourceReleases: sourceReleaseRows,
      deliveries: deliveryRows,
      deletions: deletionRows.map((row) => ({
        deletionId: row.deletionId,
        status: row.completedAt
          ? "complete"
          : [row.localPhase, row.cloudPhase, row.storagePhase].includes("failed")
            ? "failed"
            : row.localPhase,
        rowVersion: row.rowVersion,
      })),
      providerUncertaintyIncidents: providerUncertaintyRows.flatMap((row) =>
        row.providerAuthorizationId &&
        row.uncertaintyReason &&
        row.uncertaintyEvidenceSha256 &&
        row.uncertaintyReceiptSha256 &&
        row.uncertaintyRecordedAt
          ? [
              {
                jobId: row.jobId,
                jobStatus: row.jobStatus,
                jobRowVersion: row.jobRowVersion,
                providerAuthorizationId: row.providerAuthorizationId,
                uncertaintyReason: row.uncertaintyReason,
                uncertaintyEvidenceSha256: row.uncertaintyEvidenceSha256,
                uncertaintyReceiptSha256: row.uncertaintyReceiptSha256,
                uncertaintyRecordedAt: row.uncertaintyRecordedAt.toISOString(),
                maximumInputTokens: row.maximumInputTokens,
                maximumOutputTokens: row.maximumOutputTokens,
                maximumTotalTokens: row.maximumTotalTokens,
                maximumMicrousd: row.maximumMicrousd,
                resolutionState: "awaiting_owner_resolution" as const,
                ...(uncertaintyCommandByIncident.get(`${row.jobId}:${row.providerAuthorizationId}`)
                  ? {
                      resolutionCommand: uncertaintyCommandByIncident.get(
                        `${row.jobId}:${row.providerAuthorizationId}`,
                      )!,
                    }
                  : {}),
              },
            ]
          : [],
      ),
    },
    testOnlyAdapter: false,
  };
}

export async function queueCloudControlCommand(input: {
  db: Database;
  tenantId: string;
  userId: string;
  command: CloudControlCommandInput;
}): Promise<{ commandId: string; duplicate: boolean }> {
  const requested = CloudControlCommandInputSchema.parse(input.command);
  if (requested.commandKind === "re_pair_station") {
    throw new CloudControlStateError(
      "Lost-key re-pair requires the separate cloud administrator break-glass ceremony.",
    );
  }
  const requestSha256 = sha256Hex(canonicalizeJson(requested));
  return input.db.transaction(async (transaction) => {
    await transaction
      .insert(cloudExtensionSettings)
      .values({ tenantId: input.tenantId, updatedByUserId: input.userId })
      .onConflictDoNothing();
    const [settings] = await transaction
      .select()
      .from(cloudExtensionSettings)
      .where(eq(cloudExtensionSettings.tenantId, input.tenantId))
      .limit(1)
      .for("update");
    if (!settings) throw new Error("Cloud extension settings could not be initialized.");
    const existing = await transaction.query.cloudAdminCommands.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, input.tenantId),
          operators.eq(table.idempotencyKey, requested.idempotencyKey),
        ),
    });
    if (existing) {
      if (existing.safeResult.requestSha256 !== requestSha256)
        throw new CloudControlStateError(
          "The idempotency key was already used for a different command.",
        );
      return { commandId: existing.id, duplicate: true };
    }
    if (!isRestrictive(requested) && (!settings.extensionEnabled || !settings.bridgeEnabled)) {
      throw new CloudControlStateError(
        "The cloud extension and bridge must be explicitly configured before this action.",
      );
    }
    const target = await loadTargetState(transaction, input.tenantId, settings, requested);
    if (target.rowVersion !== undefined && target.rowVersion !== requested.expectedVersion) {
      throw new CloudControlVersionError(requested.expectedVersion, target.rowVersion);
    }
    const commandId = randomUUID();
    const issuedAt = new Date();
    const intended = commandIntent(requested);
    const actorEvidenceSha256 = sha256Hex(
      canonicalizeJson({ tenantId: input.tenantId, userId: input.userId }),
    );
    const partial = {
      commandVersion: "agng-owner-command-v1" as const,
      commandId,
      idempotencyKey: requested.idempotencyKey,
      actorEvidenceSha256,
      expectedBeforeSha256: sha256Hex(canonicalizeJson(target.state)),
      intendedAfterSha256: sha256Hex(canonicalizeJson(intended as JsonValue)),
      reasonCode: safeReasonCode(requested.commandKind),
      issuedAt: issuedAt.toISOString(),
      ...commandFields(requested, {
        commandId,
        actorEvidenceSha256,
        issuedAt: issuedAt.toISOString(),
      }),
    };
    const command = OwnerControlCommandSchema.parse({
      ...partial,
      commandSha256: sha256Hex(canonicalizeJson(partial)),
    });
    await applyImmediateSafetyState(transaction, input.tenantId, input.userId, settings, requested);
    await transaction.insert(cloudAdminCommands).values({
      id: commandId,
      tenantId: input.tenantId,
      actorUserId: input.userId,
      commandKind: command.commandKind,
      targetType: target.targetType,
      targetId: target.targetId,
      expectedVersion: requested.expectedVersion,
      commandPayload: command,
      reason: requested.reason,
      idempotencyKey: requested.idempotencyKey,
      safeResult: { requestSha256 },
    });
    await transaction.insert(auditEvents).values({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: "cloud_control.command_queued",
      resourceType: target.targetType,
      resourceId: target.targetId ?? commandId,
      requestId: requested.idempotencyKey,
      details: {
        commandKind: command.commandKind,
        commandSha256: command.commandSha256,
        expectedVersion: requested.expectedVersion,
        reason: requested.reason,
        expectedBeforeSha256: command.expectedBeforeSha256,
        intendedAfterSha256: command.intendedAfterSha256,
      },
    });
    return { commandId, duplicate: false };
  });
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function loadTargetState(
  tx: Tx,
  tenantId: string,
  settings: typeof cloudExtensionSettings.$inferSelect,
  input: CloudControlCommandInput,
) {
  if (input.commandKind === "resolve_provider_uncertainty") {
    const job = await tx.query.cloudJobMappings.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, tenantId),
          operators.eq(table.cloudJobId, input.jobId),
          operators.isNull(table.deletedAt),
        ),
    });
    if (!job) {
      throw new CloudControlStateError(
        "Provider uncertainty resolution requires the exact local cloud job mapping.",
      );
    }
    const authorization = await tx.query.cloudProviderExecutionAuthorizations.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, tenantId),
          operators.eq(table.cloudJobMappingId, job.id),
          operators.eq(table.providerAuthorizationId, input.providerAuthorizationId),
          operators.eq(table.status, "uncertain"),
          operators.isNotNull(table.uncertaintyReceiptSha256),
        ),
    });
    if (!authorization) {
      throw new CloudControlStateError(
        "Provider uncertainty resolution requires the exact recorded authorization incident.",
      );
    }
    return {
      targetType: "job",
      targetId: job.cloudJobId,
      rowVersion: job.leaseRowVersion,
      state: {
        cloudJobId: job.cloudJobId,
        status: job.status,
        leaseRowVersion: job.leaseRowVersion,
        providerAuthorizationId: authorization.providerAuthorizationId,
        uncertaintyReceiptSha256: authorization.uncertaintyReceiptSha256,
      },
    };
  }
  if (
    input.commandKind === "set_global_intake" ||
    input.commandKind === "pause_provider_spend" ||
    input.commandKind === "resume_provider_spend"
  ) {
    return {
      targetType: "extension",
      targetId: tenantId,
      state: {
        intakePaused: settings.intakePaused,
        maintenanceReadOnly: settings.maintenanceReadOnly,
        providerSpendPaused: settings.providerSpendPaused,
        rowVersion: settings.authoritativeControlRowVersion,
      },
      rowVersion: settings.authoritativeControlRowVersion,
    };
  }
  const identity = commandTarget(input);
  if (identity.targetType === "member") {
    const row = await tx.query.cloudMemberMappings.findFirst({
      where: (t, o) => o.and(o.eq(t.tenantId, tenantId), o.eq(t.cloudMemberId, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion: row?.rowVersion,
      state: row
        ? {
            cloudMemberId: row.cloudMemberId,
            accountStatus: row.accountStatus,
            quotaProfileVersion: row.quotaProfileVersion,
            rowVersion: row.rowVersion,
          }
        : { ...identity, expectedVersion: input.expectedVersion },
    };
  }
  if (identity.targetType === "device") {
    const row = await tx.query.cloudBridgeDevices.findFirst({
      where: (t, o) => o.and(o.eq(t.tenantId, tenantId), o.eq(t.deviceId, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion: row?.rowVersion,
      state: row
        ? {
            deviceId: row.deviceId,
            keyVersion: row.keyVersion,
            status: row.status,
            rowVersion: row.rowVersion,
          }
        : { ...identity, expectedVersion: input.expectedVersion },
    };
  }
  if (identity.targetType === "job") {
    const row = await tx.query.cloudJobMappings.findFirst({
      where: (t, o) => o.and(o.eq(t.tenantId, tenantId), o.eq(t.cloudJobId, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion: row?.leaseRowVersion,
      state: row
        ? { cloudJobId: row.cloudJobId, status: row.status, leaseRowVersion: row.leaseRowVersion }
        : { ...identity, expectedVersion: input.expectedVersion },
    };
  }
  if (identity.targetType === "processing_profile") {
    const row = await tx.query.cloudProcessingProfiles.findFirst({
      where: (t, o) =>
        o.and(o.eq(t.tenantId, tenantId), o.eq(t.publicProfileId, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion:
        row?.rowVersion ?? (input.commandKind === "publish_profile_definition" ? 0 : undefined),
      state: row
        ? {
            processingProfileId: row.publicProfileId,
            version: row.version,
            status: row.status,
            profileSha256: row.profileSha256,
            rowVersion: row.rowVersion,
          }
        : input.commandKind === "publish_profile_definition"
          ? { ...identity, rowVersion: 0 }
          : { ...identity, expectedVersion: input.expectedVersion },
    };
  }
  if (identity.targetType === "quota_definition") {
    const row = await tx.query.cloudQuotaDefinitions.findFirst({
      where: (t, o) =>
        o.and(o.eq(t.tenantId, tenantId), o.eq(t.publicQuotaProfileId, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion: row?.rowVersion ?? 0,
      state: row
        ? {
            quotaProfileId: row.publicQuotaProfileId,
            code: row.code,
            version: row.version,
            status: row.status,
            definitionChecksum: row.definitionSha256,
            rowVersion: row.rowVersion,
          }
        : { ...identity, rowVersion: 0 },
    };
  }
  if (identity.targetType === "source_release") {
    const row = await tx.query.cloudSourceReleases.findFirst({
      where: (t, o) =>
        o.and(o.eq(t.tenantId, tenantId), o.eq(t.publicReleaseId, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion:
        row?.rowVersion ??
        (input.commandKind === "publish_source_release_definition" ? 0 : undefined),
      state: row
        ? {
            sourceReleaseId: row.publicReleaseId,
            version: row.version,
            status: row.status,
            bindingSha256: row.bindingSha256,
            rowVersion: row.rowVersion,
          }
        : input.commandKind === "publish_source_release_definition"
          ? { ...identity, rowVersion: 0 }
          : { ...identity, expectedVersion: input.expectedVersion },
    };
  }
  if (input.commandKind === "retry_deletion" || input.commandKind === "reconcile_deletion") {
    const row = await tx.query.cloudDeletionReconciliations.findFirst({
      where: (t, o) =>
        o.and(o.eq(t.tenantId, tenantId), o.eq(t.cloudRequestId, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion: row?.rowVersion,
      state: row
        ? {
            deletionId: row.cloudRequestId,
            localPhase: row.localPhase,
            completed: Boolean(row.completedAt),
            rowVersion: row.rowVersion,
          }
        : { ...identity, expectedVersion: input.expectedVersion },
    };
  }
  if (input.commandKind === "reconcile_delivery") {
    const row = await tx.query.cloudDeliveryOutbox.findFirst({
      where: (t, o) => o.and(o.eq(t.tenantId, tenantId), o.eq(t.id, identity.targetId!)),
    });
    return {
      ...identity,
      rowVersion: row?.rowVersion,
      state: row
        ? {
            deliveryId: row.id,
            status: row.status,
            attempts: row.attemptCount,
            rowVersion: row.rowVersion,
          }
        : { ...identity, expectedVersion: input.expectedVersion },
    };
  }
  return { ...identity, state: { ...identity, expectedVersion: input.expectedVersion } };
}

function commandTarget(input: CloudControlCommandInput): {
  targetType: string;
  targetId: string | null;
} {
  if (input.commandKind === "publish_quota_definition")
    return { targetType: "quota_definition", targetId: input.definition.quotaProfileId };
  if (input.commandKind === "publish_profile_definition")
    return {
      targetType: "processing_profile",
      targetId: input.definition.processingProfileId,
    };
  if (input.commandKind === "publish_source_release_definition")
    return { targetType: "source_release", targetId: input.definition.sourceReleaseId };
  if ("memberId" in input) return { targetType: "member", targetId: input.memberId };
  if ("targetDeviceId" in input) return { targetType: "device", targetId: input.targetDeviceId };
  if ("jobId" in input) return { targetType: "job", targetId: input.jobId };
  if ("uploadId" in input) return { targetType: "upload", targetId: input.uploadId };
  if ("processingProfileId" in input)
    return { targetType: "processing_profile", targetId: input.processingProfileId };
  if ("sourceReleaseId" in input)
    return { targetType: "source_release", targetId: input.sourceReleaseId };
  if ("enrollmentId" in input) return { targetType: "pairing", targetId: input.enrollmentId };
  if ("deletionId" in input) return { targetType: "deletion", targetId: input.deletionId };
  if ("targetId" in input)
    return {
      targetType:
        input.commandKind === "inspect_bounded_audit" ? input.targetKind : "reconciliation",
      targetId: input.targetId,
    };
  return { targetType: "extension", targetId: null };
}

function commandFields(
  input: CloudControlCommandInput,
  evidence: { commandId: string; actorEvidenceSha256: string; issuedAt: string },
): Record<string, unknown> {
  const fields = Object.fromEntries(
    Object.entries(input).filter(
      ([key]) => !["reason", "idempotencyKey", "expectedVersion"].includes(key),
    ),
  );
  const expectedRowVersion = input.expectedVersion;
  if (input.commandKind === "begin_device_rotation" || input.commandKind === "re_pair_station") {
    const ceremonyId = randomUUID();
    return {
      ...fields,
      ceremonyId,
      expectedRowVersion,
      ownerConfirmationSha256: sha256Hex(
        canonicalizeJson({
          confirmationVersion: "agng-local-owner-device-key-confirmation-v1",
          commandId: evidence.commandId,
          actorEvidenceSha256: evidence.actorEvidenceSha256,
          commandKind: input.commandKind,
          ceremonyId,
          targetDeviceId: input.targetDeviceId,
          expectedRowVersion,
          expectedKeyVersion: input.expectedKeyVersion,
          issuedAt: evidence.issuedAt,
        }),
      ),
    };
  }
  return { ...fields, expectedRowVersion };
}

function commandIntent(input: CloudControlCommandInput): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => !["reason", "idempotencyKey"].includes(key)),
  );
}

async function applyImmediateSafetyState(
  tx: Tx,
  tenantId: string,
  userId: string,
  settings: typeof cloudExtensionSettings.$inferSelect,
  input: CloudControlCommandInput,
): Promise<void> {
  const observedAt = new Date();
  const patch = immediateRestrictiveSafetyPatch(input);
  if (Object.keys(patch).length > 0) {
    await tx
      .update(cloudExtensionSettings)
      .set({
        ...patch,
        rowVersion: settings.rowVersion + 1,
        updatedByUserId: userId,
        updatedAt: observedAt,
      })
      .where(eq(cloudExtensionSettings.tenantId, tenantId));
  }

  const memberId = "memberId" in input ? input.memberId : undefined;
  const restrictiveMemberStatus =
    input.commandKind === "set_member_status" && input.targetStatus !== "active"
      ? input.targetStatus
      : input.commandKind === "initiate_account_deletion"
        ? "deletion_pending"
        : input.commandKind === "reject_member" || input.commandKind === "revoke_member"
          ? "suspended"
          : undefined;
  if (memberId && restrictiveMemberStatus) {
    const member = await tx.query.cloudMemberMappings.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, tenantId),
          operators.eq(table.cloudMemberId, memberId),
        ),
    });
    if (member) {
      await tx
        .update(cloudMemberMappings)
        .set({
          accountStatus: restrictiveMemberStatus,
          suspendedAt: member.suspendedAt ?? observedAt,
          updatedAt: observedAt,
        })
        .where(
          and(eq(cloudMemberMappings.tenantId, tenantId), eq(cloudMemberMappings.id, member.id)),
        );
      await tx
        .update(cloudJobMappings)
        .set({ cancellationRequestedAt: observedAt, updatedAt: observedAt })
        .where(
          and(
            eq(cloudJobMappings.tenantId, tenantId),
            eq(cloudJobMappings.cloudMemberMappingId, member.id),
            isNull(cloudJobMappings.deletedAt),
          ),
        );
    }
  }

  if (
    input.commandKind === "revoke_device" ||
    input.commandKind === "unpair_device" ||
    input.commandKind === "begin_device_rotation" ||
    input.commandKind === "re_pair_station"
  ) {
    await tx
      .update(cloudBridgeDevices)
      .set({
        status:
          input.commandKind === "revoke_device"
            ? "revoked"
            : input.commandKind === "unpair_device"
              ? "unpaired"
              : "paused",
        ...(input.commandKind === "revoke_device" ? { revokedAt: observedAt } : {}),
        ...(input.commandKind === "unpair_device" ? { unpairedAt: observedAt } : {}),
        updatedAt: observedAt,
      })
      .where(
        and(
          eq(cloudBridgeDevices.tenantId, tenantId),
          eq(cloudBridgeDevices.deviceId, input.targetDeviceId),
        ),
      );
    await tx
      .update(cloudExtensionSettings)
      .set({
        intakePaused: true,
        providerSpendPaused: true,
        bridgeStatus: "paused",
        stationStatus: "paused",
        ...(Object.keys(patch).length === 0 ? { rowVersion: settings.rowVersion + 1 } : {}),
        updatedByUserId: userId,
        updatedAt: observedAt,
      })
      .where(eq(cloudExtensionSettings.tenantId, tenantId));
  }

  if (input.commandKind === "cancel_job") {
    await tx
      .update(cloudJobMappings)
      .set({ cancellationRequestedAt: observedAt, updatedAt: observedAt })
      .where(
        and(
          eq(cloudJobMappings.tenantId, tenantId),
          eq(cloudJobMappings.cloudJobId, input.jobId),
          isNull(cloudJobMappings.deletedAt),
        ),
      );
  }

  if (input.commandKind === "quarantine_upload" || input.commandKind === "delete_upload") {
    const imported = await tx.query.cloudImportedUploads.findFirst({
      where: (table, operators) =>
        operators.and(
          operators.eq(table.tenantId, tenantId),
          operators.eq(table.cloudUploadId, input.uploadId),
          operators.isNull(table.deletedAt),
        ),
    });
    if (imported) {
      await tx
        .update(cloudImportedUploads)
        .set({ status: "quarantined", updatedAt: observedAt })
        .where(
          and(
            eq(cloudImportedUploads.tenantId, tenantId),
            eq(cloudImportedUploads.id, imported.id),
          ),
        );
      await tx
        .update(cloudJobMappings)
        .set({ cancellationRequestedAt: observedAt, updatedAt: observedAt })
        .where(
          and(
            eq(cloudJobMappings.tenantId, tenantId),
            eq(cloudJobMappings.id, imported.cloudJobMappingId),
          ),
        );
    }
  }

  if (input.commandKind === "revoke_profile") {
    await tx
      .update(cloudProcessingProfiles)
      .set({ status: "revoked", revokedAt: observedAt, updatedAt: observedAt })
      .where(
        and(
          eq(cloudProcessingProfiles.tenantId, tenantId),
          eq(cloudProcessingProfiles.publicProfileId, input.processingProfileId),
        ),
      );
  }

  if (input.commandKind === "revoke_source_release") {
    await tx
      .update(cloudSourceReleases)
      .set({ status: "revoked", revokedAt: observedAt })
      .where(
        and(
          eq(cloudSourceReleases.tenantId, tenantId),
          eq(cloudSourceReleases.publicReleaseId, input.sourceReleaseId),
        ),
      );
  }
}

/**
 * A local command may fail or be rejected after it is queued. Therefore only fail-closed
 * transitions are reflected before the authoritative signed cloud receipt/snapshot arrives.
 * Resume/reactivate paths deliberately return no patch.
 */
export function immediateRestrictiveSafetyPatch(
  input: CloudControlCommandInput,
): Partial<typeof cloudExtensionSettings.$inferInsert> {
  if (input.commandKind === "set_global_intake" && input.intakeState !== "active") {
    return {
      intakePaused: true,
      maintenanceReadOnly: input.intakeState === "maintenance" || input.intakeState === "read_only",
      bridgeStatus: "paused",
      stationStatus: "paused",
    };
  }
  if (input.commandKind === "pause_provider_spend") return { providerSpendPaused: true };
  return {};
}

function isRestrictive(input: CloudControlCommandInput): boolean {
  return (
    input.commandKind === "pause_provider_spend" ||
    input.commandKind === "re_pair_station" ||
    input.commandKind === "revoke_device" ||
    input.commandKind === "unpair_device" ||
    input.commandKind === "reject_member" ||
    input.commandKind === "revoke_member" ||
    input.commandKind === "revoke_profile" ||
    input.commandKind === "revoke_source_release" ||
    input.commandKind === "quarantine_upload" ||
    input.commandKind === "delete_upload" ||
    input.commandKind === "cancel_job" ||
    input.commandKind === "initiate_account_deletion" ||
    (input.commandKind === "set_global_intake" && input.intakeState !== "active") ||
    (input.commandKind === "set_member_status" && input.targetStatus !== "active")
  );
}

function safeReasonCode(kind: OwnerControlCommand["commandKind"]): string {
  return `owner_requested_${kind}`.slice(0, 80);
}

export async function pendingCloudControlWork(db: Database, tenantId: string): Promise<number> {
  const [result] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(cloudDeliveryOutbox)
    .where(
      and(
        eq(cloudDeliveryOutbox.tenantId, tenantId),
        inArray(cloudDeliveryOutbox.status, ["pending", "retryable"]),
        isNull(cloudDeliveryOutbox.deliveredAt),
      ),
    );
  return result?.count ?? 0;
}

export class CloudControlStateError extends Error {
  readonly status = 409;
  readonly expose = true;
  constructor(message: string) {
    super(message);
    this.name = "CloudControlStateError";
  }
}

export class CloudControlVersionError extends CloudControlStateError {
  constructor(
    readonly expectedVersion: number,
    readonly currentVersion: number,
  ) {
    super(
      `The target changed (expected version ${expectedVersion}, current version ${currentVersion}). Refresh before retrying.`,
    );
    this.name = "CloudControlVersionError";
  }
}
