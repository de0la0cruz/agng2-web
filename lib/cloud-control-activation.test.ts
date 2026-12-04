import { describe, expect, it } from "vitest";

import {
  CloudControlActivationInputSchema,
  activationRequestSha256,
  assertActivationReceipt,
} from "./cloud-control-activation.js";

const activation = {
  activationVersion: "agng-local-cloud-activation-v1" as const,
  idempotencyKey: "123e4567-e89b-42d3-a456-426614174001",
  reason: "Activate only after G3, G4, and G5 evidence passed.",
  expectedSettingsVersion: 3,
  deviceId: "123e4567-e89b-42d3-a456-426614174002",
  expectedDeviceVersion: 1,
  portalUrl: "https://agng-private-preview.netlify.app/",
  deployId: "deploy_20260716_001",
  supabaseProjectRef: "abcdefghijklmnopqrst",
  cloudMigrationTag: "cloud-migrations-v4",
  g3EvidenceSha256: "3".repeat(64),
  g4EvidenceSha256: "4".repeat(64),
  g5EvidenceSha256: "5".repeat(64),
};

describe("local cloud activation contract", () => {
  it("requires exact versions, HTTPS origin, and all three gate evidence digests", () => {
    expect(CloudControlActivationInputSchema.parse(activation)).toMatchObject({
      expectedSettingsVersion: 3,
      expectedDeviceVersion: 1,
    });
    expect(() =>
      CloudControlActivationInputSchema.parse({
        ...activation,
        portalUrl: "https://example.netlify.app/path?secret=no",
      }),
    ).toThrow();
    expect(() =>
      CloudControlActivationInputSchema.parse({ ...activation, g5EvidenceSha256: "" }),
    ).toThrow();
  });

  it("treats an exact receipt as idempotent and conflicts on reused evidence keys", () => {
    const digest = activationRequestSha256(activation);
    expect(() => assertActivationReceipt({ requestSha256: digest }, digest)).not.toThrow();
    expect(() => assertActivationReceipt({ requestSha256: "0".repeat(64) }, digest)).toThrow(
      /different activation evidence/u,
    );
  });
});
