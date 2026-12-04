import { describe, expect, it } from "vitest";

import { isRetryableRun } from "./run-actions";

describe("run retry eligibility", () => {
  it.each([
    ["sync", "failed"],
    ["sync", "cancelled"],
    ["synthesis", "failed"],
    ["synthesis", "cancelled"],
    ["cleanup", "failed"],
    ["cleanup", "cancelled"],
  ])("allows a terminal durable %s run in state %s", (kind, status) => {
    expect(isRetryableRun({ kind, status })).toBe(true);
  });

  it.each([
    ["sync", "completed"],
    ["synthesis", "awaiting_approval"],
    ["retrieval", "failed"],
    ["chat", "cancelled"],
    ["write", "failed"],
  ])("rejects a %s run in state %s", (kind, status) => {
    expect(isRetryableRun({ kind, status })).toBe(false);
  });
});
