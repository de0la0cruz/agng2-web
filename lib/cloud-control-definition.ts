import {
  providerModelPolicyChecksum,
  withProcessingProfileDefinitionChecksum,
  withQuotaDefinitionChecksum,
  withSourceReleaseDefinitionChecksum,
  type ProcessingProfileDefinitionChecksumInput,
  type ProviderModelPolicy,
  type QuotaDefinitionChecksumInput,
  type SourceReleaseDefinitionChecksumInput,
} from "@agng/cloud-contracts";
import { z } from "zod";

import type { CloudControlCommandInput } from "./cloud-control";

interface CommandEvidenceInput {
  expectedVersion: number;
  reason: string;
  idempotencyKey?: string;
}

export type QuotaDefinitionFields = QuotaDefinitionChecksumInput & {
  targetState: "draft" | "active";
};

export type ProcessingProfileDefinitionFields = Omit<
  ProcessingProfileDefinitionChecksumInput,
  "modelPolicy"
> & {
  targetState: "draft" | "published";
  modelPolicy: Omit<ProviderModelPolicy, "checksum">;
};

export type SourceReleaseDefinitionFields = SourceReleaseDefinitionChecksumInput & {
  targetState: "draft" | "published";
};

export type DefinitionPublicationInput = CommandEvidenceInput &
  (
    | { definitionKind: "quota"; definition: QuotaDefinitionFields }
    | { definitionKind: "profile"; definition: ProcessingProfileDefinitionFields }
    | { definitionKind: "source"; definition: SourceReleaseDefinitionFields }
  );

const publicationBase = {
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().trim().min(3).max(1_000),
  idempotencyKey: z.string().uuid(),
} as const;

/** The exact typed contract builder below performs the definition-specific strict validation. */
export const DefinitionPublicationInputSchema = z.discriminatedUnion("definitionKind", [
  z
    .object({ ...publicationBase, definitionKind: z.literal("quota"), definition: z.unknown() })
    .strict(),
  z
    .object({ ...publicationBase, definitionKind: z.literal("profile"), definition: z.unknown() })
    .strict(),
  z
    .object({ ...publicationBase, definitionKind: z.literal("source"), definition: z.unknown() })
    .strict(),
]);

/** Computes all hashes server-side; browser input never supplies a trusted checksum. */
export function buildDefinitionPublicationCommand(input: unknown): CloudControlCommandInput {
  const publication = DefinitionPublicationInputSchema.parse(input);
  const evidence = {
    expectedVersion: publication.expectedVersion,
    reason: publication.reason,
    idempotencyKey: publication.idempotencyKey,
  };
  if (publication.definitionKind === "quota") {
    return buildQuotaDefinitionCommand({
      ...evidence,
      definition: publication.definition as QuotaDefinitionFields,
    });
  }
  if (publication.definitionKind === "profile") {
    return buildProcessingProfileDefinitionCommand({
      ...evidence,
      definition: publication.definition as ProcessingProfileDefinitionFields,
    });
  }
  return buildSourceReleaseDefinitionCommand({
    ...evidence,
    definition: publication.definition as SourceReleaseDefinitionFields,
  });
}

export function buildQuotaDefinitionCommand(
  input: CommandEvidenceInput & { definition: QuotaDefinitionFields },
): CloudControlCommandInput {
  return {
    commandKind: "publish_quota_definition",
    expectedVersion: exactExpectedVersion(input.expectedVersion),
    reason: input.reason,
    idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
    definition: withQuotaDefinitionChecksum(input.definition),
  };
}

export function buildProcessingProfileDefinitionCommand(
  input: CommandEvidenceInput & { definition: ProcessingProfileDefinitionFields },
): CloudControlCommandInput {
  const modelPolicy = {
    ...input.definition.modelPolicy,
    checksum: providerModelPolicyChecksum(input.definition.modelPolicy),
  };
  return {
    commandKind: "publish_profile_definition",
    expectedVersion: exactExpectedVersion(input.expectedVersion),
    reason: input.reason,
    idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
    definition: withProcessingProfileDefinitionChecksum({
      ...input.definition,
      modelPolicy,
    }),
  };
}

export function buildSourceReleaseDefinitionCommand(
  input: CommandEvidenceInput & { definition: SourceReleaseDefinitionFields },
): CloudControlCommandInput {
  return {
    commandKind: "publish_source_release_definition",
    expectedVersion: exactExpectedVersion(input.expectedVersion),
    reason: input.reason,
    idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
    definition: withSourceReleaseDefinitionChecksum(input.definition),
  };
}

function exactExpectedVersion(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("Expected row version must be a non-negative whole number.");
  }
  return value;
}
