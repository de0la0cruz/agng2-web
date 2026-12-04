import { describe, expect, it } from "vitest";

import {
  buildOperationsMilestones,
  canonicalTrafficLaneIds,
  classifyGateState,
  compareGrokReceiptCandidates,
  coordinationStatusFor,
  isGrokTerminalDisposition,
  milestoneProgressFor,
  nextActionFor,
  parseClaudeTerminalArtifact,
  parseCodexApplyQueue,
  parseGitWorktreePorcelain,
  parsePredicateQueue,
  parseReleasedGrokWriterTranches,
  planDerivedUiFreeze,
  progressFor,
  trafficStateFor,
} from "./handshake-operations";
import type { HandshakeGate, OperationsMilestoneCriterion } from "./handshake-operations-types";

describe("handshake operations status", () => {
  it("parses attached and detached Git worktrees without exposing extra porcelain fields", () => {
    expect(
      parseGitWorktreePorcelain(`worktree /private/tmp/agng-handshake-claude-codex
HEAD 1234567890abcdef
branch refs/heads/coordination/claude-codex

worktree /private/tmp/agng-agent-bridge-executor-recovery
HEAD abcdef1234567890
detached
`),
    ).toEqual([
      {
        path: "/private/tmp/agng-handshake-claude-codex",
        head: "1234567890abcdef",
        branch: "coordination/claude-codex",
      },
      {
        path: "/private/tmp/agng-agent-bridge-executor-recovery",
        head: "abcdef1234567890",
        branch: "detached",
      },
    ]);
  });

  it("excludes worktrees that Git explicitly marks prunable", () => {
    expect(
      parseGitWorktreePorcelain(`worktree /private/tmp/agng-handshake-stale
HEAD 1111111111111111
branch refs/heads/coordination/stale
prunable gitdir file points to non-existent location

worktree /private/tmp/agng-handshake-live
HEAD 2222222222222222
branch refs/heads/coordination/live
`),
    ).toEqual([
      {
        path: "/private/tmp/agng-handshake-live",
        head: "2222222222222222",
        branch: "coordination/live",
      },
    ]);
  });

  it("parses the canonical predicate table and keeps missing evidence unresolved", () => {
    const source = `## Claude–Codex predicate queue

| ID | Predicate | Current state | Owner / next action |
| --- | --- | --- | --- |
| C0 | \`ARCHITECT_CALIBRATION_COMPLETE\` | verified | owner |
| C1 | \`SOP_ROUNDTRIP_VERIFIED\` | active implementation | writer |
| C2 | \`MIDFLIGHT_HANDOFF_ACCEPTED\` | dependency-blocked | wait |
| C3 | settled \`ACTIVE_ARCHITECT_ENABLED\` | missing | drive |

## Other
`;
    expect(parsePredicateQueue(source, "Claude–Codex predicate queue", "C")).toEqual([
      {
        id: "C0",
        label: "ARCHITECT_CALIBRATION_COMPLETE",
        detail: "verified",
        state: "complete",
      },
      {
        id: "C1",
        label: "SOP_ROUNDTRIP_VERIFIED",
        detail: "active implementation",
        state: "active",
      },
      {
        id: "C2",
        label: "MIDFLIGHT_HANDOFF_ACCEPTED",
        detail: "dependency-blocked",
        state: "blocked",
      },
      {
        id: "C3",
        label: "settled ACTIVE_ARCHITECT_ENABLED",
        detail: "missing",
        state: "pending",
      },
    ]);
  });

  it("treats negative completion wording as unresolved", () => {
    expect(classifyGateState("not verified")).toBe("pending");
    expect(classifyGateState("missing live artifact")).toBe("pending");
    expect(
      classifyGateState("source correctness closed; live mint ineligible until reservation"),
    ).toBe("pending");
    expect(classifyGateState("library surface shipped and verified; live mint ineligible")).toBe(
      "pending",
    );
    expect(classifyGateState("sealed")).toBe("complete");
    expect(classifyGateState("OpenAI/Codex origin completed and released")).toBe("complete");
  });

  it("calculates regressive progress from remaining blockers", () => {
    const gates: HandshakeGate[] = Array.from({ length: 10 }, (_, index) => ({
      id: `G${index}`,
      label: `Gate ${index}`,
      state: index < 8 ? "complete" : index === 8 ? "active" : "pending",
      detail: "",
    }));
    expect(progressFor(gates)).toMatchObject({
      baselineBlockers: 10,
      remainingBlockers: 2,
      resolvedBlockerDelta: 8,
      percentComplete: 80,
      completed: 8,
      active: 1,
    });
  });

  it("does not inflate the Grok blocker delta from ineligible live predicates", () => {
    const source = `## Grok–Codex predicate queue

| ID | Predicate | Current state | Owner / next action |
| --- | --- | --- | --- |
| G0 | Calibration | verified closed at generation 7 | receipt |
| G1 | SOP | missing | drive |
| G2 | Handoff | missing | wait |
| G3 | Enable | missing | wait |
| G4 | Proof lock | missing | wait |
| G5 | Grok acknowledgment | source correctness closed; live mint ineligible until reservation | wait |
| G6 | Codex acknowledgment | library surface shipped and verified; live mint ineligible | wait |
| G7 | Origin bundle | live evidence dependency-blocked | wait |
| G8 | Durable seal | missing | wait |
| G9 | Restart verification | missing | wait |
`;
    const progress = progressFor(parsePredicateQueue(source, "Grok–Codex predicate queue", "G"));
    expect(progress).toMatchObject({
      completed: 1,
      total: 10,
      remainingBlockers: 9,
      resolvedBlockerDelta: 1,
      percentComplete: 10,
    });
  });

  it("selects the earliest unresolved dependency instead of a later active gate", () => {
    const gates: HandshakeGate[] = [
      { id: "G0", label: "Calibration", state: "complete", detail: "" },
      { id: "G1", label: "SOP round trip", state: "pending", detail: "" },
      { id: "G5", label: "Architect acknowledgement", state: "active", detail: "" },
    ];
    expect(nextActionFor(gates)).toBe("G1 · SOP round trip");
  });

  it("requires explicit apply-queue completion instead of guessing from a work item id", () => {
    const source = `## Codex apply queue

1. W07 — completed and released at 62a45b5.
2. W08 — active implementation.
3. Live drive — serialized after W08.
`;
    expect(parseCodexApplyQueue(source).map(({ id, state }) => ({ id, state }))).toEqual([
      { id: "X1", state: "complete" },
      { id: "X2", state: "active" },
      { id: "X3", state: "blocked" },
    ]);
  });

  it("retains released Grok writer tranches when a newer roster contains only active work", () => {
    const releasedRoster = JSON.stringify({
      agents: [
        { id: "W01", role: "WRITER", status: "RELEASED_COMMITTED", task: "FIRST_TRANCHE" },
        { id: "R02", role: "RO", status: "RO_STANDBY", task: "AUDIT_ONLY" },
      ],
    });
    const activeRoster = JSON.stringify({
      agents: [{ id: "P01", role: "WRITER", mode: "WRITE", task: "CURRENT_TRANCHE" }],
    });
    expect(parseReleasedGrokWriterTranches(releasedRoster, "older")).toEqual(["FIRST_TRANCHE"]);
    expect(parseReleasedGrokWriterTranches(activeRoster, "newer")).toEqual([]);
  });

  it("counts a released Grok writer from a terminal status board", () => {
    const statusBoard = JSON.stringify({
      event: "POST_W07_COHORT_COMPLETE",
      cohort: { completed: 15 },
      writers: {
        P01: {
          task: "PORT_W07_TO_GROK_WORKTREE",
          pen: "pen-grok-port-w07-to-grok-wt-1",
          status: "RELEASED",
        },
      },
      activePens: [],
    });
    expect(parseReleasedGrokWriterTranches(statusBoard, "status")).toEqual([
      "PORT_W07_TO_GROK_WORKTREE",
    ]);
  });

  it("registers exactly four Codex, twenty-five Claude, and sixteen Grok lanes", () => {
    const ids = [...canonicalTrafficLaneIds()];
    expect(ids).toHaveLength(45);
    expect(ids.filter((id) => id.includes("CODEX"))).toHaveLength(4);
    expect(ids.filter((id) => id.includes("CLAUDE"))).toHaveLength(25);
    expect(ids.filter((id) => id.includes("GROK"))).toHaveLength(16);
  });

  it("counts only verified terminal criteria toward milestone progress", () => {
    const criteria: OperationsMilestoneCriterion[] = [
      {
        id: "M1",
        label: "Verified",
        state: "verified",
        evidenceClass: "VERIFIED_POSTCONDITION",
        detail: "",
      },
      {
        id: "M2",
        label: "Active",
        state: "active",
        evidenceClass: "LIAISON_REPORTED",
        detail: "",
      },
      {
        id: "M3",
        label: "Blocked",
        state: "blocked",
        evidenceClass: "LIAISON_REPORTED",
        detail: "",
      },
      {
        id: "M4",
        label: "Pending",
        state: "pending",
        evidenceClass: "STATUS_UNVERIFIED",
        detail: "",
      },
    ];
    expect(milestoneProgressFor(criteria)).toEqual({
      state: "blocked",
      verified: 1,
      active: 1,
      blocked: 1,
      total: 4,
      percentComplete: 25,
    });
  });

  it("does not count a verified label without verified postcondition evidence", () => {
    const criteria: OperationsMilestoneCriterion[] = [
      {
        id: "M1",
        label: "Structurally marked verified",
        state: "verified",
        evidenceClass: "DIRECTLY_OBSERVED",
        detail: "Byte presence is not semantic completion.",
      },
    ];
    expect(milestoneProgressFor(criteria)).toEqual({
      state: "pending",
      verified: 0,
      active: 0,
      blocked: 0,
      total: 1,
      percentComplete: 0,
    });
  });

  it("requires fresh explicit activity newer than a terminal receipt for green", () => {
    const now = Date.parse("2026-07-28T10:30:00Z");
    const terminal = Date.parse("2026-07-28T10:25:00Z");
    expect(trafficStateFor({ now })).toBe("yellow");
    expect(trafficStateFor({ now, terminalObservedAt: terminal })).toBe("red");
    expect(
      trafficStateFor({
        now,
        terminalObservedAt: terminal,
        activeObservedAt: terminal,
      }),
    ).toBe("red");
    expect(
      trafficStateFor({
        now,
        terminalObservedAt: terminal,
        activeObservedAt: Date.parse("2026-07-28T10:29:00Z"),
      }),
    ).toBe("green");
    expect(
      trafficStateFor({
        now,
        terminalObservedAt: terminal,
        activeObservedAt: Date.parse("2026-07-28T10:26:00Z"),
      }),
    ).toBe("yellow");
    expect(
      trafficStateFor({
        now,
        terminalObservedAt: terminal,
        activeObservedAt: Date.parse("2026-07-28T10:24:00Z"),
      }),
    ).toBe("red");
    expect(
      trafficStateFor({
        now,
        activeObservedAt: Date.parse("2026-07-28T10:00:00Z"),
      }),
    ).toBe("yellow");
  });

  it("classifies missing, old, and future coordination plans fail-closed", () => {
    const now = Date.parse("2026-07-28T12:30:00Z");
    expect(coordinationStatusFor(0, now)).toBe("missing");
    expect(coordinationStatusFor(now - 9 * 60_000, now)).toBe("fresh");
    expect(coordinationStatusFor(now - 11 * 60_000, now)).toBe("stale");
    expect(coordinationStatusFor(now + 60_001, now)).toBe("stale");
  });

  it("freezes all plan-derived progress and next actions when coordination is stale", () => {
    const gates: HandshakeGate[] = Array.from({ length: 10 }, (_, index) => ({
      id: `C${index}`,
      label: `Gate ${index}`,
      state: "complete",
      detail: "reported complete",
    }));
    const frozen = planDerivedUiFreeze(gates, false);
    expect(frozen.progress).toMatchObject({
      completed: 0,
      total: 10,
      percentComplete: 0,
    });
    expect(frozen.gates.every((gate) => gate.state === "pending")).toBe(true);
    expect(frozen.nextAction).toBe(
      "Refresh the coordination plan from current durable receipts before counting gates.",
    );

    const milestones = buildOperationsMilestones({
      claudeGates: gates,
      grokGates: gates.map((gate, index) => ({ ...gate, id: `G${index}` })),
      proofLockState: "SEALED_WITH_RECEIPT",
      planSource: "status `CLEAN_COMMITTED_SOURCE_BOUND`",
      coordinationStatus: "stale",
      publicCheckpoint: { local: "", cloud: "", blockchain: "", integration: "" },
    });
    for (const id of ["claude-codex", "codex-grok"] as const) {
      const milestone = milestones.find((candidate) => candidate.id === id);
      expect(milestone).toMatchObject({
        verified: 0,
        percentComplete: 0,
        nextAction:
          "Refresh the coordination plan from current durable receipts before counting gates.",
      });
      expect(
        milestone?.criteria.every(
          (criterion) =>
            criterion.state === "pending" && criterion.evidenceClass === "STATUS_UNVERIFIED",
        ),
      ).toBe(true);
    }
  });

  it("requires semantic Claude terminal evidence instead of a matching sidecar alone", () => {
    const now = Date.parse("2026-07-28T12:30:00Z");
    const expected = {
      laneId: "CLAUDE_OPEN_AGENCY_1",
      task: "Anthropic pinned transport proof preflight",
    };
    const valid = {
      schemaVersion: 1,
      kind: "agng.claude.lane.terminal.v1",
      laneId: expected.laneId,
      task: expected.task,
      baseRevision: "2c9311fecca53dd77d898e981b40248fce60edf1",
      terminalDisposition: "TERMINAL_RECEIPT_HELD",
      recordedAt: "2026-07-28T12:29:00Z",
      sourceBindingDigest: "a".repeat(64),
    };
    expect(parseClaudeTerminalArtifact(JSON.stringify(valid), expected, now)).toEqual({
      recordedAt: Date.parse(valid.recordedAt),
      disposition: "TERMINAL_RECEIPT_HELD",
    });
    expect(parseClaudeTerminalArtifact("{}", expected, now)).toBeUndefined();
    expect(
      parseClaudeTerminalArtifact(
        JSON.stringify({ ...valid, laneId: "CLAUDE_OPEN_AGENCY_2" }),
        expected,
        now,
      ),
    ).toBeUndefined();
    expect(
      parseClaudeTerminalArtifact(
        JSON.stringify({ ...valid, task: "different task" }),
        expected,
        now,
      ),
    ).toBeUndefined();
    expect(
      parseClaudeTerminalArtifact(
        JSON.stringify({ ...valid, sourceBindingDigest: "not-a-digest" }),
        expected,
        now,
      ),
    ).toBeUndefined();
    expect(
      parseClaudeTerminalArtifact(
        JSON.stringify({ ...valid, recordedAt: "2026-07-28T12:31:01Z" }),
        expected,
        now,
      ),
    ).toBeUndefined();
  });

  it("orders Grok receipts by bounded content time with deterministic ties", () => {
    const olderMtimeNewerReceipt = {
      path: "/tmp/a",
      observedAt: 100,
      recordedAt: 300,
      toolCount: 1,
    };
    const newerMtimeOlderReceipt = {
      path: "/tmp/b",
      observedAt: 200,
      recordedAt: 250,
      toolCount: 50,
    };
    expect(
      [newerMtimeOlderReceipt, olderMtimeNewerReceipt].sort(compareGrokReceiptCandidates)[0],
    ).toBe(olderMtimeNewerReceipt);

    const tiedLowTools = { path: "/tmp/c", observedAt: 300, recordedAt: 300, toolCount: 1 };
    const tiedHighTools = { path: "/tmp/d", observedAt: 300, recordedAt: 300, toolCount: 2 };
    expect([tiedLowTools, tiedHighTools].sort(compareGrokReceiptCandidates)[0]).toBe(tiedHighTools);
  });

  it("accepts only exact Grok terminal dispositions", () => {
    for (const disposition of [
      "TERMINAL_RECEIPT_HELD",
      "RELEASED",
      "COMPLETED",
      "FAILED",
      "CANCELLED",
      "STOPPED",
    ]) {
      expect(isGrokTerminalDisposition(disposition)).toBe(true);
    }
    for (const disposition of ["NOT_TERMINAL", "TERMINALLY_READY", "complete", "ACTIVE"]) {
      expect(isGrokTerminalDisposition(disposition)).toBe(false);
    }
  });

  it("keeps SOP prerequisites and lock restart-read independent", () => {
    const claudeGates: HandshakeGate[] = [
      { id: "C1", label: "SOP reported", state: "complete", detail: "complete" },
    ];
    const grokGates: HandshakeGate[] = [
      { id: "G1", label: "SOP reported", state: "complete", detail: "complete" },
    ];
    const baseInput = {
      claudeGates,
      grokGates,
      planSource: "",
      coordinationStatus: "fresh" as const,
      publicCheckpoint: { local: "", cloud: "", blockchain: "", integration: "" },
    };
    const milestones = buildOperationsMilestones({
      ...baseInput,
      proofLockState: "SEALED_WITH_RECEIPT",
    });
    const sop = milestones.find((milestone) => milestone.id === "sop-ship");
    expect(sop).toMatchObject({ verified: 0, percentComplete: 0 });
    expect(
      sop?.criteria
        .filter((criterion) => /^S[1-6]$/u.test(criterion.id))
        .every((criterion) => criterion.state !== "verified"),
    ).toBe(true);
    const lock = milestones.find((milestone) => milestone.id === "lock");
    expect(lock?.criteria.find((criterion) => criterion.id === "L2")).toMatchObject({
      state: "active",
      evidenceClass: "LIAISON_REPORTED",
    });
    expect(lock?.criteria.find((criterion) => criterion.id === "L3")).toMatchObject({
      state: "pending",
      evidenceClass: "STATUS_UNVERIFIED",
    });

    for (const proofLockState of ["INCOMPLETE", "UNVERIFIED", "NOT_SEALED", "UNSEALED"]) {
      const negative = buildOperationsMilestones({ ...baseInput, proofLockState }).find(
        (milestone) => milestone.id === "lock",
      );
      expect(negative?.criteria.find((criterion) => criterion.id === "L2")?.state).toBe("pending");
      expect(negative?.criteria.find((criterion) => criterion.id === "L3")?.state).toBe("pending");
    }
  });
});
