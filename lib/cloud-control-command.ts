import type { CloudControlCommandInput } from "./cloud-control";

export const ADVANCED_COMMAND_KINDS = [
  "set_member_status",
  "assign_quota_profile",
  "revoke_device",
  "begin_device_rotation",
  "reconcile_job",
  "retry_delivery",
  "pair_station",
  "re_pair_station",
  "unpair_device",
  "reject_member",
  "reactivate_member",
  "revoke_member",
  "publish_profile",
  "revoke_profile",
  "publish_source_release",
  "revoke_source_release",
  "inspect_bounded_audit",
  "quarantine_upload",
  "release_upload",
  "delete_upload",
  "cancel_job",
  "retry_job",
  "resolve_provider_uncertainty",
  "export_member_data",
  "initiate_account_deletion",
  "reconcile_cleanup",
  "reconcile_delivery",
  "reconcile_deletion",
  "retry_deletion",
] as const;

export type AdvancedCommandKind = (typeof ADVANCED_COMMAND_KINDS)[number];

export function buildAdvancedCommand(input: {
  kind: AdvancedCommandKind;
  targetId: string;
  secondaryId: string;
  expectedVersion: number;
  expectedKeyVersion: number;
  targetStatus: "active" | "suspended";
  auditTargetKind: "member" | "upload" | "job" | "artifact" | "device" | "deletion";
  providerAuthorizationId?: string;
  resolutionBasis?: "exact_provider_dashboard" | "conservative_maximum";
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  accountedMicrousd?: number | null;
  resolutionEvidenceSha256?: string;
  reason: string;
  idempotencyKey?: string;
}): CloudControlCommandInput {
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)
    throw new Error("Expected row version must be a non-negative whole number.");
  if (!UUID_PATTERN.test(input.targetId))
    throw new Error("Enter the target UUID for this command.");
  const common = {
    expectedVersion: input.expectedVersion,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
  };
  switch (input.kind) {
    case "set_member_status":
      return {
        ...common,
        commandKind: input.kind,
        memberId: input.targetId,
        targetStatus: input.targetStatus,
      };
    case "assign_quota_profile":
      if (!UUID_PATTERN.test(input.secondaryId))
        throw new Error("Assign quota profile requires its profile UUID in Secondary UUID.");
      return {
        ...common,
        commandKind: input.kind,
        memberId: input.targetId,
        quotaProfileId: input.secondaryId,
      };
    case "revoke_device":
    case "begin_device_rotation":
    case "unpair_device":
      if (!Number.isSafeInteger(input.expectedKeyVersion) || input.expectedKeyVersion < 1)
        throw new Error("Expected key version must be a positive whole number.");
      return {
        ...common,
        commandKind: input.kind,
        targetDeviceId: input.targetId,
        expectedKeyVersion: input.expectedKeyVersion,
      };
    case "reconcile_job":
    case "retry_delivery":
    case "cancel_job":
    case "retry_job":
      return { ...common, commandKind: input.kind, jobId: input.targetId };
    case "pair_station":
      return { ...common, commandKind: input.kind, enrollmentId: input.targetId };
    case "re_pair_station":
      if (!Number.isSafeInteger(input.expectedKeyVersion) || input.expectedKeyVersion < 1)
        throw new Error("Expected key version must be a positive whole number.");
      return {
        ...common,
        commandKind: input.kind,
        targetDeviceId: input.targetId,
        expectedKeyVersion: input.expectedKeyVersion,
      };
    case "reject_member":
    case "reactivate_member":
    case "revoke_member":
      return { ...common, commandKind: input.kind, memberId: input.targetId };
    case "publish_profile":
    case "revoke_profile":
      return { ...common, commandKind: input.kind, processingProfileId: input.targetId };
    case "publish_source_release":
    case "revoke_source_release":
      return { ...common, commandKind: input.kind, sourceReleaseId: input.targetId };
    case "inspect_bounded_audit":
      return {
        ...common,
        commandKind: input.kind,
        targetKind: input.auditTargetKind,
        targetId: input.targetId,
      };
    case "quarantine_upload":
    case "release_upload":
    case "delete_upload":
      return { ...common, commandKind: input.kind, uploadId: input.targetId };
    case "export_member_data":
      return {
        ...common,
        commandKind: input.kind,
        memberId: input.targetId,
        exportFormat: "agng-member-export-v1",
      };
    case "initiate_account_deletion":
      return { ...common, commandKind: input.kind, memberId: input.targetId };
    case "reconcile_cleanup":
    case "reconcile_delivery":
    case "reconcile_deletion":
      return { ...common, commandKind: input.kind, targetId: input.targetId };
    case "retry_deletion":
      return { ...common, commandKind: input.kind, deletionId: input.targetId };
    case "resolve_provider_uncertainty": {
      if (!UUID_PATTERN.test(input.providerAuthorizationId ?? "")) {
        throw new Error("Select the exact recorded provider-authorization incident.");
      }
      if (!SHA256_PATTERN.test(input.resolutionEvidenceSha256 ?? "")) {
        throw new Error("Enter the SHA-256 of the exact resolution evidence.");
      }
      if (!input.resolutionBasis) throw new Error("Select an uncertainty resolution basis.");
      const usage = [
        input.inputTokens,
        input.outputTokens,
        input.totalTokens,
        input.accountedMicrousd,
      ];
      if (input.resolutionBasis === "exact_provider_dashboard") {
        if (usage.some((value) => !isNonnegativeInteger(value))) {
          throw new Error(
            "Exact dashboard resolution requires all four non-negative usage values.",
          );
        }
        if (input.totalTokens !== (input.inputTokens ?? 0) + (input.outputTokens ?? 0)) {
          throw new Error("Exact input and output tokens must add to total tokens.");
        }
      } else if (usage.some((value) => value !== null && value !== undefined)) {
        throw new Error("Conservative resolution cannot claim observed provider usage.");
      }
      return {
        ...common,
        commandKind: input.kind,
        jobId: input.targetId,
        providerAuthorizationId: input.providerAuthorizationId!,
        resolutionBasis: input.resolutionBasis,
        inputTokens:
          input.resolutionBasis === "exact_provider_dashboard" ? input.inputTokens! : null,
        outputTokens:
          input.resolutionBasis === "exact_provider_dashboard" ? input.outputTokens! : null,
        totalTokens:
          input.resolutionBasis === "exact_provider_dashboard" ? input.totalTokens! : null,
        accountedMicrousd:
          input.resolutionBasis === "exact_provider_dashboard" ? input.accountedMicrousd! : null,
        resolutionEvidenceSha256: input.resolutionEvidenceSha256!,
      };
    }
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

function isNonnegativeInteger(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
