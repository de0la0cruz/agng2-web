import { describe, expect, it, vi } from "vitest";

import {
  CloudControlQueueCheckInputSchema,
  signalRunningCloudBridge,
} from "./cloud-control-queue-check";

describe("audited local queue-check wake", () => {
  it("requires exact version, reason, and idempotency evidence", () => {
    expect(
      CloudControlQueueCheckInputSchema.safeParse({
        actionVersion: "agng-local-check-queue-v1",
        idempotencyKey: "123e4567-e89b-42d3-a456-426614174000",
        expectedSettingsVersion: 3,
        reason: "Owner requested an immediate outbound mailbox check.",
      }).success,
    ).toBe(true);
    expect(
      CloudControlQueueCheckInputSchema.safeParse({
        actionVersion: "agng-local-check-queue-v1",
        idempotencyKey: "bad",
        expectedSettingsVersion: -1,
        reason: "x",
      }).success,
    ).toBe(false);
  });

  it("signals only the exact PID in the configured bridge lock", async () => {
    const signalProcess = vi.fn();
    const uid = process.getuid?.() ?? 501;
    await expect(
      signalRunningCloudBridge({
        readProcessLock: async () => ({
          lockVersion: "agng-cloud-bridge-process-lock-v1",
          pid: 4242,
          uid,
          entrypoint: "/Users/owner/agng/apps/cloud-bridge/src/index.ts",
        }),
        readProcessCommand: async () => "node /Users/owner/agng/apps/cloud-bridge/src/index.ts",
        signalProcess,
      }),
    ).resolves.toBe("signaled");
    expect(signalProcess).toHaveBeenCalledWith(4242, "SIGUSR1");
    await expect(
      signalRunningCloudBridge({
        readProcessLock: async () => ({
          lockVersion: "agng-cloud-bridge-process-lock-v1",
          pid: 4242,
          uid,
          entrypoint: "/Users/owner/not-the-bridge.ts",
        }),
        readProcessCommand: async () => "node something-else.ts",
        signalProcess,
      }),
    ).rejects.toThrow(/process identity is invalid/u);
  });
});
