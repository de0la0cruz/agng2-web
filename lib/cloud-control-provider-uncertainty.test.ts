import { describe, expect, it } from "vitest";

import type { Database } from "@agng/db";

import {
  CloudControlStateError,
  queueCloudControlCommand,
  type CloudControlCommandInput,
} from "./cloud-control.js";

type Predicate =
  | { op: "eq"; field: string; value: unknown }
  | { op: "is_null" | "is_not_null"; field: string }
  | { op: "and"; parts: Predicate[] };

const operators = {
  eq: (field: string, value: unknown): Predicate => ({ op: "eq", field, value }),
  isNull: (field: string): Predicate => ({ op: "is_null", field }),
  isNotNull: (field: string): Predicate => ({ op: "is_not_null", field }),
  and: (...parts: Predicate[]): Predicate => ({ op: "and", parts }),
};

function hasPredicate(
  predicate: Predicate,
  expected: { op: Predicate["op"]; field: string; value?: unknown },
): boolean {
  if (predicate.op === "and") {
    return predicate.parts.some((part) => hasPredicate(part, expected));
  }
  return (
    predicate.op === expected.op &&
    predicate.field === expected.field &&
    (!("value" in predicate) || predicate.value === expected.value)
  );
}

function createDatabaseHarness(input: {
  tenantId: string;
  controlRowVersion: number;
  jobId: string;
  jobRowVersion: number;
  providerAuthorizationId: string;
  authorizationJobMatches?: boolean;
}) {
  const jobMappingId = "123e4567-e89b-42d3-a456-426614174103";
  const storedCommands: Record<string, unknown>[] = [];
  let jobPredicate: Predicate | undefined;
  let authorizationPredicate: Predicate | undefined;
  const completed = Promise.resolve([] as unknown[]);
  const insertResult = {
    onConflictDoNothing: () => completed,
    then: completed.then.bind(completed),
  };
  const where = (
    callback: (table: Record<string, string>, queryOperators: typeof operators) => Predicate,
    table: Record<string, string>,
  ) => callback(table, operators);
  const transaction = {
    insert: () => ({
      values: (value: Record<string, unknown>) => {
        if (value.commandPayload !== undefined) storedCommands.push(value);
        return insertResult;
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => ({
            for: async () => [
              {
                tenantId: input.tenantId,
                extensionEnabled: true,
                bridgeEnabled: true,
                intakePaused: false,
                maintenanceReadOnly: false,
                providerSpendPaused: true,
                authoritativeControlRowVersion: input.controlRowVersion,
              },
            ],
          }),
        }),
      }),
    }),
    query: {
      cloudAdminCommands: {
        findFirst: async (options: {
          where: (table: Record<string, string>, queryOperators: typeof operators) => Predicate;
        }) => {
          const predicate = where(options.where, {
            tenantId: "admin.tenantId",
            idempotencyKey: "admin.idempotencyKey",
          });
          return storedCommands.find(
            (command) =>
              hasPredicate(predicate, {
                op: "eq",
                field: "admin.tenantId",
                value: command.tenantId,
              }) &&
              hasPredicate(predicate, {
                op: "eq",
                field: "admin.idempotencyKey",
                value: command.idempotencyKey,
              }),
          );
        },
      },
      cloudJobMappings: {
        findFirst: async (options: {
          where: (table: Record<string, string>, queryOperators: typeof operators) => Predicate;
        }) => {
          jobPredicate = where(options.where, {
            tenantId: "job.tenantId",
            cloudJobId: "job.cloudJobId",
            deletedAt: "job.deletedAt",
          });
          if (
            !hasPredicate(jobPredicate, {
              op: "eq",
              field: "job.tenantId",
              value: input.tenantId,
            }) ||
            !hasPredicate(jobPredicate, {
              op: "eq",
              field: "job.cloudJobId",
              value: input.jobId,
            }) ||
            !hasPredicate(jobPredicate, { op: "is_null", field: "job.deletedAt" })
          ) {
            return undefined;
          }
          return {
            id: jobMappingId,
            tenantId: input.tenantId,
            cloudJobId: input.jobId,
            leaseRowVersion: input.jobRowVersion,
            status: "failed",
          };
        },
      },
      cloudProviderExecutionAuthorizations: {
        findFirst: async (options: {
          where: (table: Record<string, string>, queryOperators: typeof operators) => Predicate;
        }) => {
          authorizationPredicate = where(options.where, {
            tenantId: "authorization.tenantId",
            cloudJobMappingId: "authorization.cloudJobMappingId",
            providerAuthorizationId: "authorization.providerAuthorizationId",
            status: "authorization.status",
            uncertaintyReceiptSha256: "authorization.uncertaintyReceiptSha256",
          });
          if (
            !hasPredicate(authorizationPredicate, {
              op: "eq",
              field: "authorization.tenantId",
              value: input.tenantId,
            }) ||
            !hasPredicate(authorizationPredicate, {
              op: "eq",
              field: "authorization.cloudJobMappingId",
              value: jobMappingId,
            }) ||
            !hasPredicate(authorizationPredicate, {
              op: "eq",
              field: "authorization.providerAuthorizationId",
              value: input.providerAuthorizationId,
            }) ||
            !hasPredicate(authorizationPredicate, {
              op: "eq",
              field: "authorization.status",
              value: "uncertain",
            }) ||
            !hasPredicate(authorizationPredicate, {
              op: "is_not_null",
              field: "authorization.uncertaintyReceiptSha256",
            }) ||
            input.authorizationJobMatches === false
          ) {
            return undefined;
          }
          return {
            providerAuthorizationId: input.providerAuthorizationId,
            uncertaintyReceiptSha256: "a".repeat(64),
          };
        },
      },
    },
  };
  const database = {
    transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(transaction),
  } as unknown as Database;
  return {
    database,
    storedCommands,
    predicates: () => ({ jobPredicate, authorizationPredicate }),
  };
}

function resolutionCommand(input: {
  jobId: string;
  providerAuthorizationId: string;
  expectedVersion: number;
  idempotencyKey: string;
}): Extract<CloudControlCommandInput, { commandKind: "resolve_provider_uncertainty" }> {
  return {
    commandKind: "resolve_provider_uncertainty",
    jobId: input.jobId,
    providerAuthorizationId: input.providerAuthorizationId,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
    reason: "Owner reconciled the exact recorded provider incident.",
    resolutionBasis: "conservative_maximum",
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    accountedMicrousd: null,
    resolutionEvidenceSha256: "b".repeat(64),
  };
}

describe("provider-uncertainty Cloud Control binding", () => {
  const tenantId = "123e4567-e89b-42d3-a456-426614174100";
  const userId = "123e4567-e89b-42d3-a456-426614174101";
  const jobId = "123e4567-e89b-42d3-a456-426614174102";
  const providerAuthorizationId = "123e4567-e89b-42d3-a456-426614174104";
  const idempotencyKey = "123e4567-e89b-42d3-a456-426614174105";

  it("signs the exact job row version and replays one tenant/job/idempotency binding", async () => {
    const harness = createDatabaseHarness({
      tenantId,
      controlRowVersion: 91,
      jobId,
      jobRowVersion: 7,
      providerAuthorizationId,
    });
    const command = resolutionCommand({
      jobId,
      providerAuthorizationId,
      expectedVersion: 7,
      idempotencyKey,
    });

    await expect(
      queueCloudControlCommand({ db: harness.database, tenantId, userId, command }),
    ).resolves.toMatchObject({ duplicate: false });
    expect(harness.storedCommands).toHaveLength(1);
    expect(harness.storedCommands[0]).toMatchObject({
      tenantId,
      commandKind: "resolve_provider_uncertainty",
      targetType: "job",
      targetId: jobId,
      expectedVersion: 7,
      idempotencyKey,
      commandPayload: {
        commandKind: "resolve_provider_uncertainty",
        jobId,
        providerAuthorizationId,
        expectedRowVersion: 7,
      },
    });
    expect(harness.predicates().jobPredicate).toBeDefined();
    expect(harness.predicates().authorizationPredicate).toBeDefined();

    await expect(
      queueCloudControlCommand({ db: harness.database, tenantId, userId, command }),
    ).resolves.toMatchObject({ duplicate: true });
    expect(harness.storedCommands).toHaveLength(1);
    await expect(
      queueCloudControlCommand({
        db: harness.database,
        tenantId,
        userId,
        command: { ...command, resolutionEvidenceSha256: "c".repeat(64) },
      }),
    ).rejects.toBeInstanceOf(CloudControlStateError);
    expect(harness.storedCommands).toHaveLength(1);
  });

  it("rejects the unrelated global-control version and a mismatched authorization/job", async () => {
    const versionMismatch = createDatabaseHarness({
      tenantId,
      controlRowVersion: 91,
      jobId,
      jobRowVersion: 7,
      providerAuthorizationId,
    });
    await expect(
      queueCloudControlCommand({
        db: versionMismatch.database,
        tenantId,
        userId,
        command: resolutionCommand({
          jobId,
          providerAuthorizationId,
          expectedVersion: 91,
          idempotencyKey,
        }),
      }),
    ).rejects.toMatchObject({
      expectedVersion: 91,
      currentVersion: 7,
    });
    expect(versionMismatch.storedCommands).toHaveLength(0);

    const authorizationMismatch = createDatabaseHarness({
      tenantId,
      controlRowVersion: 7,
      jobId,
      jobRowVersion: 7,
      providerAuthorizationId,
      authorizationJobMatches: false,
    });
    await expect(
      queueCloudControlCommand({
        db: authorizationMismatch.database,
        tenantId,
        userId,
        command: resolutionCommand({
          jobId,
          providerAuthorizationId,
          expectedVersion: 7,
          idempotencyKey: "123e4567-e89b-42d3-a456-426614174106",
        }),
      }),
    ).rejects.toThrow("exact recorded authorization incident");
    expect(authorizationMismatch.storedCommands).toHaveLength(0);
  });
});
