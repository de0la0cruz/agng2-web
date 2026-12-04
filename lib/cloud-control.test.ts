import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  CloudControlCommandInputSchema,
  immediateRestrictiveSafetyPatch,
  mockCloudControlSnapshot,
} from "./cloud-control.js";

describe("local Cloud Control defaults", () => {
  it("keeps the hybrid extension inert and unmistakably test-only in mock mode", () => {
    const snapshot = mockCloudControlSnapshot();
    expect(snapshot.testOnlyAdapter).toBe(true);
    expect(snapshot.extension).toMatchObject({
      enabled: false,
      intakePaused: true,
      maintenanceReadOnly: true,
      bridgeEnabled: false,
      bridgeStatus: "disabled",
      stationStatus: "offline",
      providerSpendPaused: true,
      rowVersion: 0,
    });
    expect(snapshot.activity.activeProfiles).toBe(0);
    expect(snapshot.activity.activeSourceReleases).toBe(0);
    expect(snapshot.providerAllowanceMicrousd).toBe(0);
    expect(snapshot.deployment.siteUrl).toBeUndefined();
  });

  it("requires typed targets, optimistic versions, idempotency, and an owner reason", () => {
    const command = CloudControlCommandInputSchema.parse({
      commandKind: "revoke_device",
      targetDeviceId: "123e4567-e89b-42d3-a456-426614174000",
      expectedKeyVersion: 2,
      expectedVersion: 7,
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174001",
      reason: "Owner rotated the station after a bounded key review.",
    });
    expect(command).toMatchObject({ commandKind: "revoke_device", expectedVersion: 7 });
    expect(() =>
      CloudControlCommandInputSchema.parse({
        commandKind: "cancel_job",
        targetId: "123e4567-e89b-42d3-a456-426614174002",
        expectedVersion: 0,
        idempotencyKey: "123e4567-e89b-42d3-a456-426614174003",
        reason: "x",
      }),
    ).toThrow();
  });

  it("never opens intake before a signed authoritative resume receipt", () => {
    const common = {
      expectedVersion: 7,
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174010",
      reason: "Owner requested a controlled intake transition.",
    };
    expect(
      immediateRestrictiveSafetyPatch({
        ...common,
        commandKind: "set_global_intake",
        intakeState: "active",
      }),
    ).toEqual({});
    expect(
      immediateRestrictiveSafetyPatch({
        ...common,
        commandKind: "set_global_intake",
        intakeState: "maintenance",
      }),
    ).toMatchObject({
      intakePaused: true,
      maintenanceReadOnly: true,
      bridgeStatus: "paused",
      stationStatus: "paused",
    });
  });

  it("permits deletion_pending only through the account-deletion saga", () => {
    const common = {
      memberId: "123e4567-e89b-42d3-a456-426614174020",
      expectedVersion: 4,
      idempotencyKey: "123e4567-e89b-42d3-a456-426614174021",
      reason: "Owner initiated the bounded multi-system deletion saga.",
    };
    expect(
      CloudControlCommandInputSchema.safeParse({
        ...common,
        commandKind: "set_member_status",
        targetStatus: "deletion_pending",
      }).success,
    ).toBe(false);
    expect(
      CloudControlCommandInputSchema.safeParse({
        ...common,
        commandKind: "initiate_account_deletion",
      }).success,
    ).toBe(true);
  });

  it("queues the immediate fail-closed transition once and declares one local row version", async () => {
    const source = await readFile(new URL("./cloud-control.ts", import.meta.url), "utf8");
    const disabled = source.slice(
      source.indexOf("const disabledExtension"),
      source.indexOf("export function mockCloudControlSnapshot"),
    );
    expect(disabled.match(/\browVersion\s*:/gu)).toHaveLength(1);
    const queue = source.slice(
      source.indexOf("export async function queueCloudControlCommand"),
      source.indexOf("type Tx ="),
    );
    expect(queue.match(/await applyImmediateSafetyState\(/gu)).toHaveLength(1);
  });
});
