import { describe, expect, it } from "vitest";

import { buildAdvancedCommand } from "./cloud-control-command";

const TARGET = "123e4567-e89b-42d3-a456-426614174001";
const IDEMPOTENCY = "123e4567-e89b-42d3-a456-426614174002";

const base = {
  targetId: TARGET,
  secondaryId: "",
  expectedVersion: 7,
  expectedKeyVersion: 1,
  targetStatus: "suspended" as const,
  auditTargetKind: "job" as const,
  reason: "Test the exact typed owner command.",
  idempotencyKey: IDEMPOTENCY,
};

describe("Cloud Control advanced command builder", () => {
  it.each(["publish_profile", "revoke_profile"] as const)(
    "uses processingProfileId for %s",
    (kind) => {
      expect(buildAdvancedCommand({ ...base, kind })).toMatchObject({
        commandKind: kind,
        processingProfileId: TARGET,
        expectedVersion: 7,
      });
      expect(buildAdvancedCommand({ ...base, kind })).not.toHaveProperty("sourceReleaseId");
    },
  );

  it.each(["publish_source_release", "revoke_source_release"] as const)(
    "keeps sourceReleaseId isolated for %s",
    (kind) => {
      expect(buildAdvancedCommand({ ...base, kind })).toMatchObject({
        commandKind: kind,
        sourceReleaseId: TARGET,
      });
    },
  );

  it("builds the exact provider-dashboard uncertainty command with all bounded evidence", () => {
    expect(
      buildAdvancedCommand({
        ...base,
        kind: "resolve_provider_uncertainty",
        providerAuthorizationId: "123e4567-e89b-42d3-a456-426614174003",
        resolutionBasis: "exact_provider_dashboard",
        inputTokens: 40,
        outputTokens: 2,
        totalTokens: 42,
        accountedMicrousd: 17,
        resolutionEvidenceSha256: "a".repeat(64),
      }),
    ).toEqual({
      commandKind: "resolve_provider_uncertainty",
      providerAuthorizationId: "123e4567-e89b-42d3-a456-426614174003",
      jobId: TARGET,
      expectedVersion: 7,
      reason: base.reason,
      idempotencyKey: IDEMPOTENCY,
      resolutionBasis: "exact_provider_dashboard",
      inputTokens: 40,
      outputTokens: 2,
      totalTokens: 42,
      accountedMicrousd: 17,
      resolutionEvidenceSha256: "a".repeat(64),
    });
  });

  it("builds conservative maximum without claiming usage and rejects incomplete exact evidence", () => {
    const uncertainty = {
      ...base,
      kind: "resolve_provider_uncertainty" as const,
      providerAuthorizationId: "123e4567-e89b-42d3-a456-426614174003",
      resolutionEvidenceSha256: "b".repeat(64),
    };
    expect(
      buildAdvancedCommand({
        ...uncertainty,
        resolutionBasis: "conservative_maximum",
      }),
    ).toMatchObject({
      resolutionBasis: "conservative_maximum",
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      accountedMicrousd: null,
    });
    expect(() =>
      buildAdvancedCommand({
        ...uncertainty,
        resolutionBasis: "exact_provider_dashboard",
        inputTokens: 40,
        outputTokens: 2,
        totalTokens: 41,
        accountedMicrousd: 17,
      }),
    ).toThrow("must add to total");
  });
});
