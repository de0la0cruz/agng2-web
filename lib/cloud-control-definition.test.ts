import { describe, expect, it } from "vitest";

import { CloudControlCommandInputSchema } from "./cloud-control";
import {
  buildDefinitionPublicationCommand,
  buildProcessingProfileDefinitionCommand,
  buildQuotaDefinitionCommand,
  buildSourceReleaseDefinitionCommand,
} from "./cloud-control-definition";

const UUIDS = Array.from(
  { length: 7 },
  (_, index) => `123e4567-e89b-42d3-a456-42661417400${index}`,
);
const SHA = "a".repeat(64);
const command = {
  expectedVersion: 0,
  reason: "Publish an exact bounded definition for controlled activation.",
  idempotencyKey: UUIDS[0]!,
};

describe("typed Cloud Control definition builders", () => {
  it("computes and server-validates a quota definition checksum", () => {
    const built = buildQuotaDefinitionCommand({
      ...command,
      definition: {
        quotaProfileId: UUIDS[1]!,
        code: "private_pilot",
        version: 1,
        targetState: "active",
        maxFileBytes: 1_000_000,
        maxFilesPerJob: 2,
        maxPendingIngressBytes: 2_000_000,
        maxRetainedSources: 4,
        maxActiveJobs: 1,
        maxQueuedOrRunningJobs: 2,
        maxProviderJobsPerDay: 2,
        maxResultBytes: 200_000,
        providerTokenLimit: 20_000,
        providerBudgetMicrousd: 100_000,
      },
    });
    expect(CloudControlCommandInputSchema.parse(built)).toEqual(built);
    if (built.commandKind !== "publish_quota_definition") throw new Error("wrong command");
    expect(built.definition.definitionChecksum).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      CloudControlCommandInputSchema.safeParse({
        ...built,
        definition: { ...built.definition, maxFilesPerJob: 3 },
      }).success,
    ).toBe(false);
  });

  it("computes nested provider and full profile checksums", () => {
    const built = buildProcessingProfileDefinitionCommand({
      ...command,
      definition: {
        processingProfileId: UUIDS[2]!,
        familyId: UUIDS[3]!,
        version: 1,
        displayName: "Member uploads, provider disabled",
        targetState: "draft",
        allowedSourceModes: ["member_uploads"],
        allowedRequestKinds: ["chat", "summary"],
        retrievalLimit: 8,
        outputCharacterLimit: 8_000,
        citationExcerptLimit: 400,
        providerTokenLimit: 0,
        providerBudgetMicrousd: 0,
        semanticProcessingAllowed: false,
        ontologyChecksum: SHA,
        terminologyChecksum: SHA,
        readingProtocolChecksum: SHA,
        systemPromptChecksum: SHA,
        modelPolicy: {
          policyVersion: "agng-model-policy-v1",
          id: "provider-disabled",
          model: "disabled",
          inputMicrousdPerMillionTokens: 0,
          outputMicrousdPerMillionTokens: 0,
        },
        maxInputTokens: 1,
        maxOutputTokens: 1,
      },
    });
    expect(CloudControlCommandInputSchema.parse(built)).toEqual(built);
    if (built.commandKind !== "publish_profile_definition") throw new Error("wrong command");
    expect(built.definition.modelPolicy.checksum).toMatch(/^[a-f0-9]{64}$/u);
    expect(built.definition.definitionChecksum).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("builds a bounded member-upload provider profile entirely on the server boundary", () => {
    const built = buildDefinitionPublicationCommand({
      ...command,
      definitionKind: "profile",
      definition: {
        processingProfileId: UUIDS[2]!,
        familyId: UUIDS[3]!,
        version: 1,
        displayName: "Member uploads · bounded provider pilot",
        targetState: "published",
        allowedSourceModes: ["member_uploads"],
        allowedRequestKinds: ["chat", "monograph"],
        retrievalLimit: 8,
        outputCharacterLimit: 8_000,
        citationExcerptLimit: 400,
        providerTokenLimit: 20_000,
        providerBudgetMicrousd: 100_000,
        semanticProcessingAllowed: true,
        ontologyChecksum: SHA,
        terminologyChecksum: SHA,
        readingProtocolChecksum: SHA,
        systemPromptChecksum: SHA,
        modelPolicy: {
          policyVersion: "agng-model-policy-v1",
          id: "gpt-5.6-terra-standard-2026-07-15",
          model: "gpt-5.6-terra",
          inputMicrousdPerMillionTokens: 2_500_000,
          outputMicrousdPerMillionTokens: 15_000_000,
        },
        maxInputTokens: 12_000,
        maxOutputTokens: 2_000,
      },
    });
    expect(CloudControlCommandInputSchema.parse(built)).toEqual(built);
    if (built.commandKind !== "publish_profile_definition") throw new Error("wrong command");
    expect(built.definition.semanticProcessingAllowed).toBe(true);
    expect(built.definition.allowedRequestKinds).toEqual(["chat", "monograph"]);
    expect(built.definition.providerTokenLimit).toBeGreaterThanOrEqual(
      built.definition.maxInputTokens + built.definition.maxOutputTokens,
    );
    expect(built.definition.definitionChecksum).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("keeps one exact source alias revision-bound", () => {
    const built = buildSourceReleaseDefinitionCommand({
      ...command,
      definition: {
        sourceReleaseId: UUIDS[4]!,
        familyId: UUIDS[5]!,
        processingProfileId: UUIDS[2]!,
        version: 1,
        targetState: "draft",
        aliases: [
          {
            aliasId: UUIDS[6]!,
            opaqueAlias: "corpus-source-01",
            publicTitle: "Controlled source 01",
            revisionChecksum: SHA,
            citationExcerptLimit: 400,
          },
        ],
      },
    });
    expect(CloudControlCommandInputSchema.parse(built)).toEqual(built);
  });
});
