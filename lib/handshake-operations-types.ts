export type HandshakeProvider = "claude" | "grok" | "codex";

export type HandshakeActivity = "writing" | "auditing" | "planning" | "waiting" | "idle";

export type HandshakeGateState = "complete" | "active" | "blocked" | "pending";

export interface HandshakeGate {
  id: string;
  label: string;
  state: HandshakeGateState;
  detail: string;
}

export interface HandshakeProgress {
  completed: number;
  active: number;
  blocked: number;
  total: number;
  baselineBlockers: number;
  remainingBlockers: number;
  resolvedBlockerDelta: number;
  percentComplete: number;
}

export type HandshakeProgressKind = "canonical" | "execution";

export type EvidenceClass =
  | "DIRECTLY_OBSERVED"
  | "LIAISON_REPORTED"
  | "VERIFIED_POSTCONDITION"
  | "STATUS_UNVERIFIED";

export type TrafficState = "green" | "yellow" | "red";

export type OperationsMilestoneState = "verified" | "active" | "blocked" | "pending";

export interface OperationsMilestoneCriterion {
  id: string;
  label: string;
  state: OperationsMilestoneState;
  evidenceClass: EvidenceClass;
  detail: string;
}

export interface OperationsMilestone {
  id:
    | "sop-ship"
    | "ack"
    | "lock"
    | "claude-codex"
    | "codex-grok"
    | "claude-grok"
    | "cloning-event"
    | "dual-blockchain-ledger";
  symbol: string;
  label: string;
  state: OperationsMilestoneState;
  verified: number;
  active: number;
  blocked: number;
  total: number;
  percentComplete: number;
  currentBlocker: string;
  nextAction: string;
  criteria: OperationsMilestoneCriterion[];
}

export interface TrafficLane {
  id: string;
  model: "codex" | "claude" | "grok";
  label: string;
  role: "executive" | "liaison" | "agency";
  state: TrafficState;
  evidenceClass: EvidenceClass;
  task: string;
  backgroundActivity: string;
  detail: string;
  evidenceRef: string;
  evidenceAt: string;
  evidenceAgeSeconds: number;
  blocker: string;
  nextAction: string;
  terminalCondition: string;
}

export interface OperationsTrafficSnapshot {
  evidenceCutoff: string;
  health: "fully-green" | "healthy-with-waiting" | "degraded" | "halted";
  lanes: TrafficLane[];
  totals: {
    total: 45;
    green: number;
    yellow: number;
    red: number;
    byModel: Record<
      "codex" | "claude" | "grok",
      {
        total: number;
        green: number;
        yellow: number;
        red: number;
      }
    >;
  };
}

export interface HandshakeWorktreeStatus {
  id: string;
  provider: HandshakeProvider;
  branch: string;
  head: string;
  tree: string;
  clean: boolean;
  dirtyFiles: number;
  activity: HandshakeActivity;
  activityLabel: string;
  task: string;
  lastEvidenceAt: string;
  evidenceAgeSeconds: number;
}

export interface HandshakeProviderLane {
  provider: HandshakeProvider;
  label: string;
  handshake: string;
  formalState: string;
  proofLockState: string;
  activity: HandshakeActivity;
  activePens: number;
  activeAgents: number;
  verifiedTranches: number;
  progressKind: HandshakeProgressKind;
  nextAction: string;
  progress: HandshakeProgress;
  gates: HandshakeGate[];
  worktrees: HandshakeWorktreeStatus[];
}

export interface HandshakeOperationsSnapshot {
  generatedAt: string;
  sourceUpdatedAt: string;
  refreshAfterMs: number;
  coordinationStatus: "fresh" | "stale" | "missing";
  lanes: HandshakeProviderLane[];
  milestones: OperationsMilestone[];
  traffic: OperationsTrafficSnapshot;
  totals: {
    worktrees: number;
    live: number;
    idle: number;
    activePens: number;
    completedGates: number;
    totalGates: number;
    completedExecutionTasks: number;
    totalExecutionTasks: number;
    verifiedTranches: number;
  };
}
