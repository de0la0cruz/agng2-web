import { describe, expect, it } from "vitest";

import {
  AenLocalOperatorUnavailableError,
  createUnavailableAenLocalOperatorClient,
  projectAenOwnerControlView,
} from "./aen-owner-control-server";

describe("AEN owner-control browser projection", () => {
  it("keeps the default client inert and unavailable", async () => {
    const client = createUnavailableAenLocalOperatorClient();

    await expect(client.status()).resolves.toBeNull();
    await expect(client.command("start")).rejects.toBeInstanceOf(AenLocalOperatorUnavailableError);
  });

  it.each([
    ["STOPPED", true, true, "stopped", true, false],
    ["STARTING", true, true, "starting", false, true],
    ["RUNNING", true, true, "running", false, true],
    ["STOPPING", true, true, "stopping", false, false],
    ["DEGRADED", true, true, "degraded", false, true],
  ] as const)(
    "derives least-authority controls for %s",
    (lifecycle, startPermitted, stopPermitted, expected, canStart, canStop) => {
      expect(
        projectAenOwnerControlView({ lifecycle, startPermitted, stopPermitted }),
      ).toMatchObject({
        availability: "available",
        lifecycle: expected,
        canStart,
        canStop,
      });
    },
  );

  it("drops operator-private fields and fails malformed observations closed", () => {
    const projected = projectAenOwnerControlView({
      lifecycle: "RUNNING",
      startPermitted: false,
      stopPermitted: true,
      pid: 777,
      privateKey: "private-key-must-not-leak",
      runtimePath: "/private/runtime/must-not-leak",
      receipt: { body: "receipt-must-not-leak" },
    });

    expect(projected).toEqual({
      viewVersion: "agng-aen-owner-control-view-v1",
      availability: "available",
      lifecycle: "running",
      canStart: false,
      canStop: true,
      summary: "Local AEN devnet is running under the owner operator.",
    });
    expect(JSON.stringify(projected)).not.toMatch(/private-key|private\/runtime|receipt|777/u);

    expect(
      projectAenOwnerControlView({
        lifecycle: "RUNNING",
        startPermitted: "yes",
        stopPermitted: true,
      }),
    ).toMatchObject({
      availability: "unavailable",
      lifecycle: "unavailable",
      canStart: false,
      canStop: false,
    });
  });
});
