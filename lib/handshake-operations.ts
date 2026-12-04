import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import type {
  EvidenceClass,
  HandshakeActivity,
  HandshakeGate,
  HandshakeGateState,
  HandshakeOperationsSnapshot,
  HandshakeProgress,
  HandshakeProgressKind,
  HandshakeProvider,
  HandshakeProviderLane,
  HandshakeWorktreeStatus,
  OperationsMilestone,
  OperationsMilestoneCriterion,
  OperationsTrafficSnapshot,
  TrafficLane,
  TrafficState,
} from "./handshake-operations-types";

const execFileAsync = promisify(execFile);
const CACHE_MS = 2_000;
const FRESH_COORDINATION_MS = 10 * 60_000;
const FRESH_ACTIVE_LANE_MS = 2 * 60_000;
const MAX_GIT_OUTPUT = 1_000_000;
const LIVE_PLAN_RELATIVE_PATH = "docs/operations/continuity/handshake-critical-path.live-plan.md";
const PUBLIC_CHECKPOINT_RELATIVE_PATH =
  "docs/operations/continuity/last-accepted.public-checkpoint.v1.json";
const GROK_STATUS_ROOT = "/private/tmp";
const GROK_ACTIVATION_008_RECEIPT =
  "/private/tmp/agng-grok-critical-lanes-20260728/activation-008/GROK-TUI-ACTIVATION-008.COMPLETE.v1.json";
const GROK_UI_DASHBOARD_RECEIPT =
  "/private/tmp/agng-grok-ui-dashboard-convivio-20260728/UI_DASHBOARD_SUPPORT_WAVE_TERMINAL_RECEIPT.v1.json";
const GROK_UI_DASHBOARD_FINAL_AUDIT_RECEIPT =
  "/private/tmp/agng-grok-ui-dashboard-final-audit-20260728/UI_DASHBOARD_FINAL_AUDIT_WAVE_2_TERMINAL_RECEIPT.v1.json";
const GROK_UI_DASHBOARD_WAVE_3_RECEIPT =
  "/private/tmp/agng-grok-ui-dashboard-wave3-20260728/UI_DASHBOARD_WAVE_3_TERMINAL_RECEIPT.v1.json";
const GROK_UI_DASHBOARD_WAVE_4_RECEIPT =
  "/private/tmp/agng-grok-ui-dashboard-wave4-20260728/UI_DASHBOARD_WAVE_4_TERMINAL_RECEIPT.v1.json";
const CLAUDE_EVIDENCE_ROOT = "/private/tmp/agng-claude-50-lane-live-r1";
const ACTIVE_LANE_ENV = "AGNG_HANDSHAKE_ACTIVE_LANES";
const ACTIVE_LANE_OBSERVED_AT_ENV = "AGNG_HANDSHAKE_ACTIVE_LANES_OBSERVED_AT";
const STALE_COORDINATION_NEXT_ACTION =
  "Refresh the coordination plan from current durable receipts before counting gates.";
const HANDSHAKE_WORKTREE_PATTERN = /(?:handshake|agent-bridge-(?:architect|executor))/iu;
const TERMINAL_AGENT_STATE_PATTERN =
  /(?:complete|completed|finished|released|retired|failed|cancelled|canceled|stopped)/iu;
const CLAUDE_TERMINAL_DISPOSITIONS = new Set(["TERMINAL_RECEIPT_HELD", "FAILED", "CANCELLED"]);
const GROK_TERMINAL_DISPOSITIONS = new Set([
  "TERMINAL_RECEIPT_HELD",
  "RELEASED",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "STOPPED",
]);

let cache:
  | {
      expiresAt: number;
      value: HandshakeOperationsSnapshot;
    }
  | undefined;

interface ParsedWorktree {
  path: string;
  head: string;
  branch: string;
}

interface PlanInventoryEntry {
  holder: string;
  task: string;
  mode: string;
  state: string;
}

interface PlanReceiptEntry {
  origin: string;
  disposition: string;
}

interface GrokRosterObservation {
  observedAt: number;
  activePens: string[];
  activeAgents: number;
  releasedWriterTranches: number;
  writersByWorktree: Map<string, string>;
  activity: HandshakeActivity;
  task: string;
}

interface ActiveLaneEvidence {
  ids: Set<string>;
  observedAt: number;
}

interface TerminalLaneEvidence {
  evidenceAt: number;
  evidenceClass: EvidenceClass;
  task: string;
  detail: string;
}

interface GrokActivationObservation {
  recordedAt: number;
  currentPostTerminalGreenCount: number;
  terminalByLane: Map<string, TerminalLaneEvidence>;
}

interface PublicCheckpointObservation {
  local: string;
  cloud: string;
  blockchain: string;
  integration: string;
}

interface ClaudeLaneSpec {
  id: string;
  label: string;
  directory: string;
  task: string;
  artifact: string;
}

const CODEX_LANE_SPECS = [
  {
    id: "CODEX_ROOT_EXECUTIVE",
    label: "Root Executive Architect",
    role: "executive" as const,
    task: "Cross-model coordination and Owner reporting",
  },
  {
    id: "MAIN_CODEX_ARCHITECT",
    label: "Main Codex Architect",
    role: "liaison" as const,
    task: "Codex worktree and lane coordination",
  },
  {
    id: "CODEX_OPEN_AGENCY_1",
    label: "Codex agency lane 1",
    role: "agency" as const,
    task: "Available for a bounded critical-path assignment",
  },
  {
    id: "CODEX_OPEN_AGENCY_2",
    label: "Codex agency lane 2",
    role: "agency" as const,
    task: "Available for a bounded critical-path assignment",
  },
] as const;

const CLAUDE_LANE_SPECS: readonly ClaudeLaneSpec[] = [
  {
    id: "CLAUDE_OPEN_AGENCY_1",
    label: "Claude agency lane 1",
    directory: "lane26-anthropic-transport-preflight",
    task: "Anthropic pinned transport proof preflight",
    artifact: "ANTHROPIC_PINNED_TRANSPORT_PROOF_PREFLIGHT_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_2",
    label: "Claude agency lane 2",
    directory: "lane27-openai-transport-preflight",
    task: "OpenAI pinned transport proof preflight",
    artifact: "OPENAI_PINNED_TRANSPORT_PROOF_PREFLIGHT_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_3",
    label: "Claude agency lane 3",
    directory: "lane28-sop-freshness-invariant",
    task: "SOP envelope freshness and timestamp invariant",
    artifact: "SOP_ENVELOPE_FRESHNESS_TIMESTAMP_INVARIANT_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_4",
    label: "Claude agency lane 4",
    directory: "lane29-sop-one-use-replay",
    task: "SOP one-use transmission replay-guard matrix",
    artifact: "SOP_ONE_USE_TRANSMISSION_REPLAY_GUARD_MATRIX_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_5",
    label: "Claude agency lane 5",
    directory: "lane30-gen9-13-restart-read",
    task: "Generation 9 to 13 restart-read acceptance sequence",
    artifact: "GEN9_TO_GEN13_RESTART_READ_ACCEPTANCE_SEQUENCE_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_6",
    label: "Claude agency lane 6",
    directory: "lane31-ack-reservedat-t4",
    task: "ACK reservedAt T4 two-site source map",
    artifact: "ACK_RESERVEDAT_T4_TWO_SITE_SOURCE_MAP_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_7",
    label: "Claude agency lane 7",
    directory: "lane32-ack-ht1-ht2-hostile",
    task: "ACK HT1 and HT2 deterministic hostile-test design",
    artifact: "ACK_HT1_HT2_DETERMINISTIC_HOSTILE_TEST_DESIGN_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_8",
    label: "Claude agency lane 8",
    directory: "lane33-ack-owner-card-spend",
    task: "ACK Owner-card spend and retry-stranding matrix",
    artifact: "ACK_OWNER_CARD_SPEND_RETRY_STRANDING_MATRIX_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_9",
    label: "Claude agency lane 9",
    directory: "lane34-six-root-storage-red",
    task: "Six-root storage reconciliation plan",
    artifact: "SIX_ROOT_STORAGE_RED_RECONCILIATION_PLAN_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_10",
    label: "Claude agency lane 10",
    directory: "lane35-public-input-156",
    task: "Public-input 156-path inventory custody map",
    artifact: "PUBLIC_INPUT_156_PATH_INVENTORY_CUSTODY_MAP_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_11",
    label: "Claude agency lane 11",
    directory: "lane36-clean-tip-ancestry",
    task: "Clean-tip ancestry drift detector specification",
    artifact: "CLEAN_TIP_ANCESTRY_DRIFT_DETECTOR_SPEC_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_12",
    label: "Claude agency lane 12",
    directory: "lane37-rebaseline-binding-preflight",
    task: "Rebaseline current-source binding preflight",
    artifact: "REBASELINE_CURRENT_SOURCE_BINDING_PREFLIGHT_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_13",
    label: "Claude agency lane 13",
    directory: "lane38-prepare-16-field",
    task: "PREPARE sixteen-field manifest exactness matrix",
    artifact: "PREPARE_SIXTEEN_FIELD_MANIFEST_EXACTNESS_MATRIX_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_14",
    label: "Claude agency lane 14",
    directory: "lane39-apply-reservation-crash",
    task: "APPLY reservation-spend crash-cut matrix",
    artifact: "APPLY_RESERVATION_SPEND_CRASH_CUT_MATRIX_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_15",
    label: "Claude agency lane 15",
    directory: "lane40-source-vs-runtime-lock",
    task: "Source lock versus runtime lock acceptance map",
    artifact: "SOURCE_LOCK_VS_RUNTIME_LOCK_ACCEPTANCE_MAP_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_16",
    label: "Claude agency lane 16",
    directory: "lane41-claude-codex-witness-ready",
    task: "Claude–Codex direct-witness handshake readiness",
    artifact: "CLAUDE_CODEX_DIRECT_WITNESS_HANDSHAKE_READINESS_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_17",
    label: "Claude agency lane 17",
    directory: "lane42-grok-codex-witness-ready",
    task: "Grok–Codex direct-witness handshake readiness",
    artifact: "GROK_CODEX_DIRECT_WITNESS_HANDSHAKE_READINESS_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_18",
    label: "Claude agency lane 18",
    directory: "lane43-claude-grok-witness-ready",
    task: "Claude–Grok direct-witness handshake readiness",
    artifact: "CLAUDE_GROK_DIRECT_WITNESS_HANDSHAKE_READINESS_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_19",
    label: "Claude agency lane 19",
    directory: "lane44-triangle-closure-sequence",
    task: "Three-edge triangle closure sequence",
    artifact: "THREE_EDGE_TRIANGLE_CLOSURE_SEQUENCE_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_20",
    label: "Claude agency lane 20",
    directory: "lane45-clone-after-triangle",
    task: "Clone admission after triangle closure",
    artifact: "CLONE_ADMISSION_AFTER_TRIANGLE_CLOSURE_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_21",
    label: "Claude agency lane 21",
    directory: "lane46-local-hosting-integrity",
    task: "Local-hosting integrity dependency map",
    artifact: "LOCAL_HOSTING_INTEGRITY_DEPENDENCY_MAP_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_22",
    label: "Claude agency lane 22",
    directory: "lane47-cloud-component-integrity",
    task: "Cloud-component integrity dependency map",
    artifact: "CLOUD_COMPONENT_INTEGRITY_DEPENDENCY_MAP_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_23",
    label: "Claude agency lane 23",
    directory: "lane48-local-cloud-blockchain-sync",
    task: "Local, cloud, and blockchain synchronization plan",
    artifact: "LOCAL_CLOUD_BLOCKCHAIN_SYNC_PLAN_R1.v1.json",
  },
  {
    id: "CLAUDE_OPEN_AGENCY_24",
    label: "Claude agency lane 24",
    directory: "lane49-resumption-capsule-integrator",
    task: "New-lane resumption-capsule handoff integrator",
    artifact: "NEW_LANE_RESUMPTION_CAPSULE_HANDOFF_INTEGRATOR_R1.v1.json",
  },
] as const;

export async function loadHandshakeOperationsSnapshot(): Promise<HandshakeOperationsSnapshot> {
  const now = Date.now();
  if (cache && cache.expiresAt > now) return cache.value;

  const repositoryRoot = await resolveRepositoryRoot();
  const livePlanPath = join(repositoryRoot, LIVE_PLAN_RELATIVE_PATH);
  const publicCheckpointPath = join(repositoryRoot, PUBLIC_CHECKPOINT_RELATIVE_PATH);
  const [worktreeOutput, planSource, planStats, grokObservation, publicCheckpointSource, traffic] =
    await Promise.all([
      git(repositoryRoot, ["worktree", "list", "--porcelain"]),
      readTextOrEmpty(livePlanPath),
      statOrUndefined(livePlanPath),
      loadLatestGrokRoster(),
      readTextOrEmpty(publicCheckpointPath),
      loadOperationsTrafficSnapshot(now),
    ]);
  const parsedWorktrees = parseGitWorktreePorcelain(worktreeOutput).filter((worktree) =>
    HANDSHAKE_WORKTREE_PATTERN.test(`${worktree.path}\n${worktree.branch}`),
  );
  const inventory = parsePlanInventory(planSource);
  const receiptIndex = parseReceiptIndex(planSource);
  const planObservedAt = planStats?.mtimeMs ?? 0;
  const coordinationStatus = coordinationStatusFor(planObservedAt, now);

  const worktrees = await Promise.all(
    parsedWorktrees.slice(0, 24).map((worktree) =>
      inspectWorktree({
        worktree,
        inventory,
        planObservedAt,
        planIsFresh: coordinationStatus === "fresh",
        grokObservation,
        now,
      }),
    ),
  );

  const claudeGates = parsePredicateQueue(planSource, "Claude–Codex predicate queue", "C");
  const grokGates = parsePredicateQueue(planSource, "Grok–Codex predicate queue", "G");
  const codexGates = parseCodexApplyQueue(planSource);
  const formalStates = parseFormalStates(planSource);
  const proofLockState = parseProofLockState(planSource);
  const publicCheckpoint = parsePublicCheckpoint(publicCheckpointSource);

  const lanes: HandshakeProviderLane[] = [
    buildLane({
      provider: "claude",
      label: "Claude",
      handshake: "CLAUDE_CODEX::🤝",
      gates: claudeGates,
      formalState: formalStates.claude,
      proofLockState,
      worktrees,
      inventory,
      inventoryIsFresh: coordinationStatus === "fresh",
      progressKind: "canonical",
      verifiedTranches: verifiedReceiptCount(receiptIndex, "claude"),
      nextAction: nextActionFor(claudeGates),
    }),
    buildLane({
      provider: "grok",
      label: "Grok",
      handshake: "GROK_CODEX::🤝",
      gates: grokGates,
      formalState: formalStates.grok,
      proofLockState,
      worktrees,
      inventory,
      inventoryIsFresh: coordinationStatus === "fresh",
      progressKind: "canonical",
      verifiedTranches: Math.max(
        verifiedReceiptCount(receiptIndex, "grok"),
        grokObservation?.releasedWriterTranches ?? 0,
      ),
      ...(grokObservation ? { grokObservation } : {}),
      nextAction: nextActionFor(grokGates),
    }),
    buildLane({
      provider: "codex",
      label: "Codex",
      handshake: "PAIRWISE EXECUTION PATH",
      gates: codexGates,
      formalState:
        formalStates.claude === "SEALED" && formalStates.grok === "SEALED"
          ? "PAIRWISE COMPLETE"
          : "PAIRWISE OPEN",
      proofLockState,
      worktrees,
      inventory,
      inventoryIsFresh: coordinationStatus === "fresh",
      progressKind: "execution",
      verifiedTranches: verifiedReceiptCount(receiptIndex, "codex"),
      nextAction: nextActionFor(codexGates),
    }),
  ];
  const allWorktrees = lanes.flatMap((lane) => lane.worktrees);
  const milestones = buildOperationsMilestones({
    claudeGates,
    grokGates,
    proofLockState,
    planSource,
    coordinationStatus,
    publicCheckpoint,
    traffic,
  });
  const totals = {
    worktrees: allWorktrees.length,
    live: allWorktrees.filter((worktree) => worktree.activity !== "idle").length,
    idle: allWorktrees.filter((worktree) => worktree.activity === "idle").length,
    activePens: lanes.reduce((sum, lane) => sum + lane.activePens, 0),
    completedGates: lanes
      .filter((lane) => lane.progressKind === "canonical")
      .reduce((sum, lane) => sum + lane.progress.completed, 0),
    totalGates: lanes
      .filter((lane) => lane.progressKind === "canonical")
      .reduce((sum, lane) => sum + lane.progress.total, 0),
    completedExecutionTasks: lanes
      .filter((lane) => lane.progressKind === "execution")
      .reduce((sum, lane) => sum + lane.progress.completed, 0),
    totalExecutionTasks: lanes
      .filter((lane) => lane.progressKind === "execution")
      .reduce((sum, lane) => sum + lane.progress.total, 0),
    verifiedTranches: lanes.reduce((sum, lane) => sum + lane.verifiedTranches, 0),
  };
  const value: HandshakeOperationsSnapshot = {
    generatedAt: new Date(now).toISOString(),
    sourceUpdatedAt:
      planObservedAt > 0 ? new Date(planObservedAt).toISOString() : new Date(0).toISOString(),
    refreshAfterMs: CACHE_MS,
    coordinationStatus,
    lanes,
    milestones,
    traffic,
    totals,
  };
  cache = { expiresAt: now + CACHE_MS, value };
  return value;
}

export function parseGitWorktreePorcelain(source: string): ParsedWorktree[] {
  const worktrees: ParsedWorktree[] = [];
  let current: Partial<ParsedWorktree> = {};
  let currentIsPrunable = false;
  const flush = (): void => {
    if (!currentIsPrunable && current.path && current.head) {
      worktrees.push({
        path: current.path,
        head: current.head,
        branch: current.branch ?? "detached",
      });
    }
    current = {};
    currentIsPrunable = false;
  };
  for (const line of source.split("\n")) {
    if (line === "") {
      flush();
    } else if (line.startsWith("worktree ")) {
      if (current.path) flush();
      current.path = line.slice("worktree ".length);
    } else if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch ")) {
      current.branch = line.slice("branch refs/heads/".length);
    } else if (line === "detached") {
      current.branch = "detached";
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      currentIsPrunable = true;
    }
  }
  flush();
  return worktrees;
}

export function coordinationStatusFor(
  planObservedAt: number,
  now: number,
): HandshakeOperationsSnapshot["coordinationStatus"] {
  if (planObservedAt === 0) return "missing";
  if (planObservedAt > now + 60_000 || now - planObservedAt > FRESH_COORDINATION_MS) {
    return "stale";
  }
  return "fresh";
}

export function planDerivedUiFreeze(
  gates: HandshakeGate[],
  sourceIsFresh: boolean,
): {
  gates: HandshakeGate[];
  nextAction: string;
  progress: HandshakeProgress;
} {
  const visibleGates = sourceIsFresh
    ? gates
    : gates.map((gate) => ({
        ...gate,
        state: "pending" as const,
        detail: `Stale coordination plan; terminal state is not counted. ${gate.detail}`,
      }));
  return {
    gates: visibleGates,
    nextAction: sourceIsFresh ? nextActionFor(gates) : STALE_COORDINATION_NEXT_ACTION,
    progress: progressFor(visibleGates),
  };
}

export function parsePredicateQueue(
  source: string,
  heading: string,
  prefix: string,
): HandshakeGate[] {
  const section = markdownSection(source, heading);
  const gates: HandshakeGate[] = [];
  for (const line of section.split("\n")) {
    const cells = tableCells(line);
    if (cells.length < 4 || !new RegExp(`^${prefix}\\d+$`, "u").test(cells[0] ?? "")) continue;
    const id = cells[0] ?? "";
    const label = stripMarkdown(cells[1] ?? "");
    const detail = stripMarkdown(cells[2] ?? "");
    gates.push({ id, label, detail, state: classifyGateState(detail) });
  }
  return gates;
}

export function classifyGateState(detail: string): HandshakeGateState {
  const normalized = detail.toLowerCase();
  if (/(?:dependency-blocked|blocked|no-go|failed)/u.test(normalized)) return "blocked";
  if (
    !/(?:missing|not |\bopen\b|pending|active defect|ineligible)/u.test(normalized) &&
    /(?:complete|closed|verified|accepted|sealed|proven)/u.test(normalized)
  ) {
    return "complete";
  }
  if (/(?:active|advanced|in progress|implementation|code advanced)/u.test(normalized)) {
    return "active";
  }
  return "pending";
}

export function progressFor(gates: HandshakeGate[]): HandshakeProgress {
  const completed = gates.filter((gate) => gate.state === "complete").length;
  const active = gates.filter((gate) => gate.state === "active").length;
  const blocked = gates.filter((gate) => gate.state === "blocked").length;
  const baselineBlockers = gates.length;
  const remainingBlockers = gates.filter((gate) => gate.state !== "complete").length;
  const resolvedBlockerDelta = baselineBlockers - remainingBlockers;
  return {
    completed,
    active,
    blocked,
    total: gates.length,
    baselineBlockers,
    remainingBlockers,
    resolvedBlockerDelta,
    percentComplete:
      baselineBlockers === 0
        ? 0
        : Math.max(0, Math.min(100, Math.round((resolvedBlockerDelta / baselineBlockers) * 100))),
  };
}

export function milestoneProgressFor(
  criteria: OperationsMilestoneCriterion[],
): Pick<
  OperationsMilestone,
  "state" | "verified" | "active" | "blocked" | "total" | "percentComplete"
> {
  const verified = criteria.filter(
    (criterion) =>
      criterion.state === "verified" && criterion.evidenceClass === "VERIFIED_POSTCONDITION",
  ).length;
  const active = criteria.filter((criterion) => criterion.state === "active").length;
  const blocked = criteria.filter((criterion) => criterion.state === "blocked").length;
  const total = criteria.length;
  return {
    state:
      total > 0 && verified === total
        ? "verified"
        : blocked > 0
          ? "blocked"
          : active > 0
            ? "active"
            : "pending",
    verified,
    active,
    blocked,
    total,
    percentComplete: total === 0 ? 0 : Math.round((verified / total) * 100),
  };
}

export function buildOperationsMilestones(input: {
  claudeGates: HandshakeGate[];
  grokGates: HandshakeGate[];
  proofLockState: string;
  planSource: string;
  coordinationStatus: HandshakeOperationsSnapshot["coordinationStatus"];
  publicCheckpoint: PublicCheckpointObservation;
  traffic?: OperationsTrafficSnapshot;
}): OperationsMilestone[] {
  const planIsFresh = input.coordinationStatus === "fresh";
  const claudePlanView = planDerivedUiFreeze(input.claudeGates, planIsFresh);
  const grokPlanView = planDerivedUiFreeze(input.grokGates, planIsFresh);
  const claudeCodexCriteria = pairwiseCriteria(input.claudeGates, "C", "Claude–Codex", planIsFresh);
  const codexGrokCriteria = pairwiseCriteria(input.grokGates, "G", "Codex–Grok", planIsFresh);
  const claudeSop = input.claudeGates.find((gate) => gate.id === "C1");
  const grokSop = input.grokGates.find((gate) => gate.id === "G1");
  const sopReportedClosed =
    planIsFresh && claudeSop?.state === "complete" && grokSop?.state === "complete";
  const restartReportedClosed =
    planIsFresh &&
    input.claudeGates.find((gate) => gate.id === "C9")?.state === "complete" &&
    input.grokGates.find((gate) => gate.id === "G9")?.state === "complete";
  const lockPredicateReported = planIsFresh && input.proofLockState === "SEALED_WITH_RECEIPT";
  const sourceCandidateObserved =
    planIsFresh && /status\s+`CLEAN_COMMITTED_SOURCE_BOUND`/u.test(input.planSource);
  const localBaselineObserved = input.publicCheckpoint.local === "PHASE7_LOCAL_OWNER_BASELINE";
  const cloudBaselineObserved = input.publicCheckpoint.cloud === "LIVE_PROXY_UNPRIVILEGED";
  const blockchainRuntimeObserved =
    input.publicCheckpoint.blockchain === "ACCEPTED_BLOCKCHAIN_RUNTIME";
  const integrationObserved = input.publicCheckpoint.integration === "ACCEPTED_INTEGRATION_CANARY";

  const sopCriteria: OperationsMilestoneCriterion[] = [
    criterion(
      "S1",
      "Recovery fence lawfully lifted",
      "blocked",
      "STATUS_UNVERIFIED",
      "No exact durable fence-lift receipt is loaded by this dashboard.",
    ),
    criterion(
      "S2",
      "Expired lineage retired",
      "pending",
      "STATUS_UNVERIFIED",
      "No independently bound lineage-retirement receipt is loaded.",
    ),
    criterion(
      "S3",
      "Current source observed and bound",
      "pending",
      "STATUS_UNVERIFIED",
      "Fresh exact source binding remains independently unverified.",
    ),
    criterion(
      "S4",
      "Lawful PREPARE accepted",
      "pending",
      "STATUS_UNVERIFIED",
      "No exact accepted PREPARE candidate receipt is loaded.",
    ),
    criterion(
      "S5",
      "Exact Owner action consumed once",
      "pending",
      "STATUS_UNVERIFIED",
      "No current one-use spend receipt is loaded.",
    ),
    criterion(
      "S6",
      "Zero-provider-replay APPLY completed",
      "pending",
      "STATUS_UNVERIFIED",
      "No independently bound zero-replay APPLY receipt is loaded.",
    ),
    criterion(
      "S7",
      "SOP generation 9 → 13 round trip",
      "pending",
      sopReportedClosed ? "LIAISON_REPORTED" : "STATUS_UNVERIFIED",
      sopReportedClosed
        ? "The fresh coordination plan reports both pairwise SOP predicates closed; no bound round-trip receipt is loaded."
        : "No independently bound generation-9-to-13 round-trip receipt is loaded.",
    ),
    criterion(
      "S8",
      "Durable restart read at generation 13",
      restartReportedClosed ? "active" : "pending",
      restartReportedClosed ? "LIAISON_REPORTED" : "STATUS_UNVERIFIED",
      restartReportedClosed
        ? "The fresh coordination plan reports both restart predicates closed; no independently bound restart receipt is loaded."
        : "No generation-13 restart receipt.",
    ),
  ];
  const sopMilestone = milestone({
    id: "sop-ship",
    symbol: "🚢",
    label: "SOP ship",
    criteria: sopCriteria,
    currentBlocker: firstUnverifiedDetail(sopCriteria),
    nextAction:
      "Load each exact durable prerequisite receipt before driving the authorized SOP sequence.",
  });

  const ackCriteria: OperationsMilestoneCriterion[] = [
    criterion(
      "A1",
      "SOP ship and restart read verified",
      sopMilestone.state === "verified" ? "verified" : "blocked",
      sopMilestone.state === "verified" ? "VERIFIED_POSTCONDITION" : "LIAISON_REPORTED",
      sopMilestone.state === "verified" ? "SOP predecessor closed." : "ACK cannot precede SOP.",
    ),
    criterion(
      "A2",
      "ACK reservedAt/T4 source map",
      "pending",
      "STATUS_UNVERIFIED",
      "A generic lane artifact and matching sidecar do not establish a bound ACK source map.",
    ),
    criterion(
      "A3",
      "ACK hostile and crash-cut coverage",
      "pending",
      "STATUS_UNVERIFIED",
      "No terminal hostile-test receipt.",
    ),
    criterion(
      "A4",
      "Exact ACK authority and pen consumed",
      "pending",
      "STATUS_UNVERIFIED",
      "No one-use ACK authority receipt.",
    ),
    criterion(
      "A5",
      "Production ACK durable recognition",
      "pending",
      "STATUS_UNVERIFIED",
      "ACK remains unissued.",
    ),
  ];
  const ackMilestone = milestone({
    id: "ack",
    symbol: "ACK",
    label: "Production ACK",
    criteria: ackCriteria,
    currentBlocker: firstUnverifiedDetail(ackCriteria),
    nextAction:
      "Finish the ACK source and hostile-test packet, then request only the exact live gate.",
  });

  const lockCriteria: OperationsMilestoneCriterion[] = [
    criterion(
      "L1",
      "Production ACK recognized",
      ackMilestone.state === "verified" ? "verified" : "blocked",
      ackMilestone.state === "verified" ? "VERIFIED_POSTCONDITION" : "LIAISON_REPORTED",
      ackMilestone.state === "verified" ? "ACK predecessor closed." : "Lock cannot precede ACK.",
    ),
    criterion(
      "L2",
      "Source/runtime lock predicates verified",
      lockPredicateReported ? "active" : "pending",
      lockPredicateReported ? "LIAISON_REPORTED" : "STATUS_UNVERIFIED",
      lockPredicateReported
        ? `${input.proofLockState}; no independently bound lock receipt is loaded.`
        : "No fresh sealed source/runtime lock report.",
    ),
    criterion(
      "L3",
      "Durable lock receipt restart-read",
      "pending",
      "STATUS_UNVERIFIED",
      "A proof-lock label does not establish an independent durable restart read.",
    ),
  ];
  const lockMilestone = milestone({
    id: "lock",
    symbol: "🔒",
    label: "Technical lock",
    criteria: lockCriteria,
    currentBlocker: firstUnverifiedDetail(lockCriteria),
    nextAction:
      "Close ACK, verify the source/runtime predicates, and independently restart-read the lock receipt.",
  });

  const claudeCodexMilestone = milestone({
    id: "claude-codex",
    symbol: "🤝",
    label: "Claude ↔ Codex",
    criteria: claudeCodexCriteria,
    currentBlocker: firstUnverifiedDetail(claudeCodexCriteria),
    nextAction: claudePlanView.nextAction,
  });
  const codexGrokMilestone = milestone({
    id: "codex-grok",
    symbol: "🤝",
    label: "Codex ↔ Grok",
    criteria: codexGrokCriteria,
    currentBlocker: firstUnverifiedDetail(codexGrokCriteria),
    nextAction: grokPlanView.nextAction,
  });
  const claudeGrokCriteria: OperationsMilestoneCriterion[] = [
    criterion(
      "CG1",
      "Technical lock shared",
      lockMilestone.state === "verified" ? "verified" : "blocked",
      lockMilestone.state === "verified" ? "VERIFIED_POSTCONDITION" : "LIAISON_REPORTED",
      lockMilestone.state === "verified" ? "Lock predecessor closed." : "Lock remains open.",
    ),
    criterion("CG2", "Claude direct witness", "pending", "STATUS_UNVERIFIED", "No live receipt."),
    criterion("CG3", "Grok direct witness", "pending", "STATUS_UNVERIFIED", "No live receipt."),
    criterion(
      "CG4",
      "Participant-scoped edge seal",
      "pending",
      "STATUS_UNVERIFIED",
      "No live seal.",
    ),
    criterion(
      "CG5",
      "Exact-byte restart read",
      "pending",
      "STATUS_UNVERIFIED",
      "No restart receipt.",
    ),
  ];
  const claudeGrokMilestone = milestone({
    id: "claude-grok",
    symbol: "🤝",
    label: "Claude ↔ Grok",
    criteria: claudeGrokCriteria,
    currentBlocker: firstUnverifiedDetail(claudeGrokCriteria),
    nextAction: "After lock, collect both witnesses, seal the edge, and restart-read it.",
  });

  const pairwiseMilestones = [
    claudeCodexMilestone,
    codexGrokMilestone,
    claudeGrokMilestone,
  ] as const;
  const cloneCriteria: OperationsMilestoneCriterion[] = [
    ...pairwiseMilestones.map((pairwise, index) =>
      criterion(
        `CL${index + 1}`,
        `${pairwise.label} sealed`,
        pairwise.state === "verified" ? "verified" : "blocked",
        pairwise.state === "verified" ? "VERIFIED_POSTCONDITION" : "LIAISON_REPORTED",
        pairwise.state === "verified" ? "Pairwise edge closed." : "Pairwise edge remains open.",
      ),
    ),
    criterion(
      "CL4",
      "Three-edge triangle sealed",
      "pending",
      "STATUS_UNVERIFIED",
      "No triangle receipt.",
    ),
    criterion(
      "CL5",
      "Clone admitted and restart-read",
      "pending",
      "STATUS_UNVERIFIED",
      "No clone receipt.",
    ),
  ];
  const cloneMilestone = milestone({
    id: "cloning-event",
    symbol: "⧉",
    label: "Cloning event",
    criteria: cloneCriteria,
    currentBlocker: firstUnverifiedDetail(cloneCriteria),
    nextAction: "Seal the three-edge triangle, then perform the separately gated clone admission.",
  });

  const dualLedgerCriteria: OperationsMilestoneCriterion[] = [
    criterion(
      "D1",
      "Clean source-bound AEN candidate",
      sourceCandidateObserved ? "active" : "pending",
      sourceCandidateObserved ? "LIAISON_REPORTED" : "STATUS_UNVERIFIED",
      sourceCandidateObserved
        ? "The fresh coordination plan records CLEAN_COMMITTED_SOURCE_BOUND; no independently bound receipt is loaded."
        : "No current source receipt.",
    ),
    criterion(
      "D2",
      "Local owner baseline",
      localBaselineObserved ? "active" : "pending",
      localBaselineObserved ? "DIRECTLY_OBSERVED" : "STATUS_UNVERIFIED",
      input.publicCheckpoint.local || "No accepted local checkpoint.",
    ),
    criterion(
      "D3",
      "Cloud baseline",
      cloudBaselineObserved ? "active" : "pending",
      cloudBaselineObserved ? "DIRECTLY_OBSERVED" : "STATUS_UNVERIFIED",
      input.publicCheckpoint.cloud || "No accepted cloud checkpoint.",
    ),
    criterion(
      "D4",
      "Accepted blockchain runtime",
      blockchainRuntimeObserved ? "active" : "blocked",
      blockchainRuntimeObserved ? "DIRECTLY_OBSERVED" : "STATUS_UNVERIFIED",
      input.publicCheckpoint.blockchain || "No accepted blockchain checkpoint.",
    ),
    criterion(
      "D5",
      "Accepted integration canary",
      integrationObserved ? "active" : "pending",
      integrationObserved ? "DIRECTLY_OBSERVED" : "STATUS_UNVERIFIED",
      input.publicCheckpoint.integration || "No accepted integration checkpoint.",
    ),
    criterion(
      "D6",
      "Clone-linked dual-ledger synchronization",
      "pending",
      "STATUS_UNVERIFIED",
      cloneMilestone.state === "verified"
        ? "Awaiting canonical dual-ledger synchronization."
        : "Cloning predecessor remains open.",
    ),
  ];
  const dualLedgerMilestone = milestone({
    id: "dual-blockchain-ledger",
    symbol: "⛓",
    label: "Dual blockchain ledger",
    criteria: dualLedgerCriteria,
    currentBlocker: firstUnverifiedDetail(dualLedgerCriteria),
    nextAction:
      "Accept the bounded local runtime, integration canary, then clone-linked synchronization.",
  });

  return [
    sopMilestone,
    ackMilestone,
    lockMilestone,
    claudeCodexMilestone,
    codexGrokMilestone,
    claudeGrokMilestone,
    cloneMilestone,
    dualLedgerMilestone,
  ];
}

function criterion(
  id: string,
  label: string,
  state: OperationsMilestoneCriterion["state"],
  evidenceClass: EvidenceClass,
  detail: string,
): OperationsMilestoneCriterion {
  return { id, label, state, evidenceClass, detail };
}

function milestone(
  input: Pick<
    OperationsMilestone,
    "id" | "symbol" | "label" | "currentBlocker" | "nextAction" | "criteria"
  >,
): OperationsMilestone {
  return { ...input, ...milestoneProgressFor(input.criteria) };
}

function pairwiseCriteria(
  gates: HandshakeGate[],
  prefix: "C" | "G",
  label: string,
  sourceIsFresh: boolean,
): OperationsMilestoneCriterion[] {
  return Array.from({ length: 10 }, (_, index) => {
    const id = `${prefix}${index}`;
    const gate = gates.find((candidate) => candidate.id === id);
    if (!gate) {
      return criterion(
        id,
        `${label} predicate ${id}`,
        "pending",
        "STATUS_UNVERIFIED",
        "No current predicate evidence.",
      );
    }
    if (!sourceIsFresh) {
      return criterion(
        id,
        gate.label,
        "pending",
        "STATUS_UNVERIFIED",
        `The live-plan record is stale: ${gate.detail}`,
      );
    }
    return criterion(
      id,
      gate.label,
      gate.state === "complete" ? "active" : gate.state,
      "LIAISON_REPORTED",
      gate.state === "complete"
        ? `${gate.detail} The coordination plan is fresh, but no independently bound terminal receipt is loaded.`
        : gate.detail,
    );
  });
}

function firstUnverifiedDetail(criteria: OperationsMilestoneCriterion[]): string {
  const first = criteria.find((criterionEntry) => criterionEntry.state !== "verified");
  return first ? `${first.id} · ${first.label}` : "None";
}

function buildLane(input: {
  provider: HandshakeProvider;
  label: string;
  handshake: string;
  gates: HandshakeGate[];
  formalState: string;
  proofLockState: string;
  worktrees: HandshakeWorktreeStatus[];
  inventory: PlanInventoryEntry[];
  inventoryIsFresh: boolean;
  progressKind: HandshakeProgressKind;
  verifiedTranches: number;
  nextAction: string;
  grokObservation?: GrokRosterObservation;
}): HandshakeProviderLane {
  const laneWorktrees = input.worktrees.filter((worktree) => worktree.provider === input.provider);
  const planView = planDerivedUiFreeze(input.gates, input.inventoryIsFresh);
  const laneGates = planView.gates;
  const laneInventory = input.inventoryIsFresh
    ? input.inventory.filter((entry) => inventoryBelongsToProvider(entry, input.provider))
    : [];
  const activePens =
    input.provider === "grok" && input.grokObservation
      ? input.grokObservation.activePens.length
      : laneInventory.filter(
          (entry) =>
            entry.state.toLowerCase().includes("active") &&
            /(?:writer|implementation|prewrite)/iu.test(entry.mode),
        ).length;
  const activity = highestActivity([
    ...laneWorktrees.map((worktree) => worktree.activity),
    ...(input.grokObservation ? [input.grokObservation.activity] : []),
  ]);
  return {
    provider: input.provider,
    label: input.label,
    handshake: input.handshake,
    formalState: input.inventoryIsFresh ? input.formalState : "STALE_COORDINATION_PLAN",
    proofLockState: input.inventoryIsFresh ? input.proofLockState : "STATUS_UNVERIFIED",
    activity,
    activePens,
    activeAgents:
      input.provider === "grok" && input.grokObservation
        ? input.grokObservation.activeAgents
        : laneInventory.filter((entry) => entry.state.toLowerCase().includes("active")).length,
    verifiedTranches: input.inventoryIsFresh ? input.verifiedTranches : 0,
    progressKind: input.progressKind,
    nextAction: input.inventoryIsFresh ? input.nextAction : planView.nextAction,
    progress: planView.progress,
    gates: laneGates,
    worktrees: laneWorktrees,
  };
}

async function inspectWorktree(input: {
  worktree: ParsedWorktree;
  inventory: PlanInventoryEntry[];
  planObservedAt: number;
  planIsFresh: boolean;
  grokObservation: GrokRosterObservation | undefined;
  now: number;
}): Promise<HandshakeWorktreeStatus> {
  const provider = providerFor(input.worktree);
  const [statusOutput, tree, commitOutput] = await Promise.all([
    git(input.worktree.path, ["status", "--porcelain=v1", "-z"]),
    git(input.worktree.path, ["rev-parse", "HEAD^{tree}"]),
    git(input.worktree.path, ["log", "-1", "--format=%ct%x00%s"]),
  ]);
  const dirtyFiles = statusOutput === "" ? 0 : statusOutput.split("\0").filter(Boolean).length;
  const [commitSeconds = "0", latestSubject = "No commit evidence"] = commitOutput
    .trim()
    .split("\0");
  const commitAt = Number(commitSeconds) * 1_000;
  const matchingInventory = input.planIsFresh
    ? input.inventory.find((entry) => inventoryBelongsToProvider(entry, provider))
    : undefined;
  const grokTask =
    provider === "grok"
      ? input.grokObservation?.writersByWorktree.get(resolve(input.worktree.path))
      : undefined;
  const planActivity =
    input.planIsFresh && matchingInventory
      ? activityFromInventory(matchingInventory)
      : ("idle" as const);
  const grokActivity =
    provider === "grok" && input.grokObservation ? input.grokObservation.activity : "idle";
  const activity = highestActivity([planActivity, grokActivity]);
  const lastEvidenceAt = Math.max(
    commitAt,
    planActivity === "idle" ? 0 : input.planObservedAt,
    grokActivity === "idle" ? 0 : (input.grokObservation?.observedAt ?? 0),
  );
  return {
    id: basename(input.worktree.path),
    provider,
    branch: input.worktree.branch,
    head: input.worktree.head,
    tree: tree.trim(),
    clean: dirtyFiles === 0,
    dirtyFiles,
    activity,
    activityLabel: activityLabel(activity),
    task: grokTask ?? matchingInventory?.task ?? latestSubject,
    lastEvidenceAt: new Date(lastEvidenceAt || commitAt || 0).toISOString(),
    evidenceAgeSeconds: Math.max(0, Math.round((input.now - (lastEvidenceAt || commitAt)) / 1_000)),
  };
}

function providerFor(worktree: ParsedWorktree): HandshakeProvider {
  const value = `${worktree.path}\n${worktree.branch}`.toLowerCase();
  if (value.includes("claude")) return "claude";
  if (value.includes("grok")) return "grok";
  return "codex";
}

function inventoryBelongsToProvider(
  entry: PlanInventoryEntry,
  provider: HandshakeProvider,
): boolean {
  const holder = entry.holder.trim().toLowerCase();
  if (holder.startsWith("claude")) return provider === "claude";
  if (holder.startsWith("grok")) return provider === "grok";
  if (holder.startsWith("codex") || holder.startsWith("`codex")) return provider === "codex";
  return holder.includes(provider);
}

function parsePlanInventory(source: string): PlanInventoryEntry[] {
  const section = markdownSection(source, "Active write and audit inventory");
  const entries: PlanInventoryEntry[] = [];
  for (const line of section.split("\n")) {
    const cells = tableCells(line);
    if (cells.length < 5 || cells[0] === "Holder" || cells[0]?.startsWith("---")) continue;
    entries.push({
      holder: stripMarkdown(cells[0] ?? ""),
      task: stripMarkdown(cells[1] ?? ""),
      mode: stripMarkdown(cells[2] ?? ""),
      state: stripMarkdown(cells[4] ?? ""),
    });
  }
  return entries;
}

function parseReceiptIndex(source: string): PlanReceiptEntry[] {
  const section = markdownSection(source, "Receipt index");
  const entries: PlanReceiptEntry[] = [];
  for (const line of section.split("\n")) {
    const cells = tableCells(line);
    if (cells.length < 4 || cells[0] === "Origin" || cells[0]?.startsWith("---")) continue;
    entries.push({
      origin: stripMarkdown(cells[0] ?? ""),
      disposition: stripMarkdown(cells[3] ?? ""),
    });
  }
  return entries;
}

function verifiedReceiptCount(entries: PlanReceiptEntry[], provider: HandshakeProvider): number {
  return entries.filter((entry) => {
    const origin = entry.origin.toLowerCase();
    const disposition = entry.disposition.toLowerCase();
    return (
      origin.includes(provider) &&
      !/(?:pending|superseded|\bopen\b|uncommitted|active)/u.test(disposition) &&
      /(?:accepted|closed|complete|committed|landed|released|verified)/u.test(disposition)
    );
  }).length;
}

export function parseCodexApplyQueue(source: string): HandshakeGate[] {
  const section = markdownSection(source, "Codex apply queue");
  const gates: HandshakeGate[] = [];
  for (const line of section.split("\n")) {
    const match = /^(\d+)\.\s+(.+)$/u.exec(line.trim());
    if (!match) continue;
    const label = stripMarkdown(match[2] ?? "");
    const explicitState = classifyGateState(label);
    const state =
      explicitState !== "pending"
        ? explicitState
        : /after|only after|serialized/u.test(label)
          ? "blocked"
          : "pending";
    gates.push({
      id: `X${match[1]}`,
      label,
      state,
      detail: label,
    });
  }
  return gates;
}

function parseFormalStates(source: string): { claude: string; grok: string } {
  const claude = /`CLAUDE_CODEX::HANDSHAKE`:\s*`([^`]+)`/u.exec(source)?.[1] ?? "UNKNOWN";
  const grok = /`GROK_CODEX::HANDSHAKE`:\s*`([^`]+)`/u.exec(source)?.[1] ?? "UNKNOWN";
  return { claude, grok };
}

function parseProofLockState(source: string): string {
  return /proof-status lock:\s*`([^`]+)`/iu.exec(source)?.[1] ?? "UNKNOWN";
}

function activityFromInventory(entry: PlanInventoryEntry): HandshakeActivity {
  const state = entry.state.toLowerCase();
  if (TERMINAL_AGENT_STATE_PATTERN.test(state) || !/\bactive\b/u.test(state)) return "idle";
  if (/(?:writer|implementation|prewrite)/iu.test(entry.mode)) return "writing";
  if (/audit/iu.test(entry.mode)) return "auditing";
  if (/(?:plan|control)/iu.test(entry.mode)) return "planning";
  return "waiting";
}

function highestActivity(activities: HandshakeActivity[]): HandshakeActivity {
  const rank: Record<HandshakeActivity, number> = {
    idle: 0,
    waiting: 1,
    planning: 2,
    auditing: 3,
    writing: 4,
  };
  return activities.reduce<HandshakeActivity>(
    (highest, activity) => (rank[activity] > rank[highest] ? activity : highest),
    "idle",
  );
}

function activityLabel(activity: HandshakeActivity): string {
  switch (activity) {
    case "writing":
      return "Live · pen writing";
    case "auditing":
      return "Live · auditing";
    case "planning":
      return "Live · critical planning";
    case "waiting":
      return "Waiting on dependency";
    case "idle":
      return "Idle";
  }
}

export function nextActionFor(gates: HandshakeGate[]): string {
  const next = gates.find((gate) => gate.state !== "complete");
  return next ? `${next.id} · ${next.label}` : "No unresolved gate found";
}

async function loadLatestGrokRoster(): Promise<GrokRosterObservation | undefined> {
  const candidates = await findGrokRosterFiles();
  const observed = (
    await Promise.all(
      candidates.map(async (path) => {
        const stats = await statOrUndefined(path);
        return stats ? { path, observedAt: stats.mtimeMs } : undefined;
      }),
    )
  )
    .filter((candidate): candidate is { path: string; observedAt: number } => Boolean(candidate))
    .sort((left, right) => {
      const observedAtDelta = right.observedAt - left.observedAt;
      const sameWave = dirname(left.path) === dirname(right.path);
      if (sameWave && Math.abs(observedAtDelta) < 1_000) {
        return grokObservationPriority(right.path) - grokObservationPriority(left.path);
      }
      return observedAtDelta;
    });
  const latest = observed[0];
  if (!latest) return undefined;
  const releasedWriterTranches = await countReleasedGrokWriterTranches(observed.slice(0, 16));
  const source = await readTextOrEmpty(latest.path, 2_000_000);
  if (!source) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const agents = Array.isArray(parsed.agents) ? parsed.agents.filter(isRecord) : [];
  const activeAgents = agents.filter((agent) => {
    const status = stringValue(agent.status) ?? stringValue(agent.durableStatus) ?? "";
    return !TERMINAL_AGENT_STATE_PATTERN.test(status);
  });
  const writers = activeAgents.filter(
    (agent) =>
      /writer/iu.test(stringValue(agent.role) ?? "") ||
      /write/iu.test(stringValue(agent.mode) ?? ""),
  );
  const writersByWorktree = new Map<string, string>();
  for (const writer of writers) {
    const worktree = stringValue(writer.worktree);
    const task =
      stringValue(writer.task) ??
      stringValue(writer.predicate) ??
      stringValue(writer.id) ??
      "Writer";
    if (worktree) writersByWorktree.set(resolve(worktree), task);
  }
  const activePens = Array.isArray(parsed.activePens)
    ? parsed.activePens.filter((value): value is string => typeof value === "string")
    : writers
        .map((writer) => stringValue(writer.penId))
        .filter((value): value is string => Boolean(value));
  const fresh = Date.now() - latest.observedAt <= FRESH_COORDINATION_MS;
  return {
    observedAt: latest.observedAt,
    activePens: fresh ? [...new Set(activePens)] : [],
    activeAgents: fresh ? activeAgents.length : 0,
    releasedWriterTranches,
    writersByWorktree: fresh ? writersByWorktree : new Map<string, string>(),
    activity: fresh
      ? writers.length > 0
        ? "writing"
        : activeAgents.length > 0
          ? "auditing"
          : "idle"
      : "idle",
    task:
      writers[0] === undefined
        ? "No current Grok writer evidence"
        : (stringValue(writers[0].task) ?? "Grok writer"),
  };
}

async function countReleasedGrokWriterTranches(
  observed: Array<{ path: string; observedAt: number }>,
): Promise<number> {
  const trancheIds = new Set<string>();
  await Promise.all(
    observed.map(async ({ path }) => {
      const source = await readTextOrEmpty(path, 2_000_000);
      for (const trancheId of parseReleasedGrokWriterTranches(source, path)) {
        trancheIds.add(trancheId);
      }
    }),
  );
  return trancheIds.size;
}

export function parseReleasedGrokWriterTranches(source: string, fallbackPrefix: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  const rosterAgents = Array.isArray(parsed.agents) ? parsed.agents.filter(isRecord) : [];
  const statusWriters: Record<string, unknown>[] = isRecord(parsed.writers)
    ? Object.entries(parsed.writers).flatMap(([id, writer]) =>
        isRecord(writer) ? [{ ...writer, id, role: stringValue(writer.role) ?? "writer" }] : [],
      )
    : [];
  return [...rosterAgents, ...statusWriters].flatMap((agent) => {
    const role = stringValue(agent.role) ?? "";
    const status = stringValue(agent.status) ?? stringValue(agent.durableStatus) ?? "";
    if (!/writer/iu.test(role) || !/(?:complete|committed|released)/iu.test(status)) return [];
    return [
      stringValue(agent.task) ??
        stringValue(agent.predicate) ??
        stringValue(agent.penId) ??
        `${fallbackPrefix}:${stringValue(agent.id) ?? "writer"}`,
    ];
  });
}

function grokObservationPriority(path: string): number {
  if (path.endsWith("/STATUS_BOARD.json")) return 2;
  if (path.endsWith("/WORKER_ROSTER.json")) return 1;
  return 0;
}

async function findGrokRosterFiles(): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(GROK_STATUS_ROOT, { withFileTypes: true });
  } catch {
    return [];
  }
  const roots = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("agng-grok-"))
    .slice(0, 64)
    .map((entry) => join(GROK_STATUS_ROOT, entry.name));
  const candidates: string[] = [];
  await Promise.all(
    roots.map(async (root) => {
      for (const path of [
        join(root, "ROSTER.json"),
        join(root, "WORKER_ROSTER.json"),
        join(root, "STATUS_BOARD.json"),
      ]) {
        if (await statOrUndefined(path)) candidates.push(path);
      }
      let children;
      try {
        children = await readdir(root, { withFileTypes: true });
      } catch {
        return;
      }
      for (const child of children.filter((entry) => entry.isDirectory()).slice(0, 12)) {
        const path = join(root, child.name, "ROSTER.json");
        if (await statOrUndefined(path)) candidates.push(path);
      }
    }),
  );
  return candidates;
}

export function trafficStateFor(input: {
  now: number;
  activeObservedAt?: number;
  terminalObservedAt?: number;
}): TrafficState {
  const activeObservedAt = input.activeObservedAt ?? 0;
  const terminalObservedAt = input.terminalObservedAt ?? 0;
  const activeIsFresh =
    activeObservedAt > 0 &&
    activeObservedAt <= input.now + 60_000 &&
    input.now - activeObservedAt <= FRESH_ACTIVE_LANE_MS;
  if (activeIsFresh && activeObservedAt > terminalObservedAt) return "green";
  if (activeObservedAt > terminalObservedAt) return "yellow";
  if (terminalObservedAt > 0) return "red";
  return "yellow";
}

async function loadOperationsTrafficSnapshot(now: number): Promise<OperationsTrafficSnapshot> {
  const laneIds = canonicalTrafficLaneIds();
  const activeEvidence = parseActiveLaneEvidence(
    process.env[ACTIVE_LANE_ENV],
    process.env[ACTIVE_LANE_OBSERVED_AT_ENV],
    laneIds,
    now,
  );
  const [grokObservation, claudeObservations] = await Promise.all([
    loadGrokActivationObservation(),
    Promise.all(CLAUDE_LANE_SPECS.map((spec) => loadClaudeLaneEvidence(spec))),
  ]);
  const lanes: TrafficLane[] = [];

  for (const spec of CODEX_LANE_SPECS) {
    const reportedAt = activeEvidence.ids.has(spec.id) ? activeEvidence.observedAt : 0;
    lanes.push(
      trafficLane({
        id: spec.id,
        model: "codex",
        label: spec.label,
        role: spec.role,
        state: trafficStateFor({ now, activeObservedAt: reportedAt }),
        evidenceClass: reportedAt > 0 ? "LIAISON_REPORTED" : ("STATUS_UNVERIFIED" as const),
        task: spec.task,
        backgroundActivity:
          reportedAt > 0
            ? "Fresh liaison report; execution proof incomplete"
            : "No current activity evidence",
        detail:
          reportedAt > 0
            ? "The environment names this lane, but does not prove occupant, scope, checkpoint, and advancing work."
            : "No fresh Codex runtime evidence was supplied to the dashboard process.",
        evidenceRef: reportedAt > 0 ? "Codex liaison report" : "No evidence",
        evidenceAt: reportedAt,
        blocker:
          reportedAt > 0
            ? "Verified occupant, scope, checkpoint, and progress samples are absent."
            : "Fresh explicit runtime evidence is absent.",
        nextAction:
          reportedAt > 0
            ? "Supply a verified dual-sample runtime receipt."
            : "Assign a bounded task and supply verified runtime evidence.",
        terminalCondition: "Material receipt or explicit handoff",
        now,
      }),
    );
  }

  const claudeRootId = "MAIN_CLAUDE_ARCHITECT";
  const claudeRootActiveAt = activeEvidence.ids.has(claudeRootId) ? activeEvidence.observedAt : 0;
  lanes.push(
    trafficLane({
      id: claudeRootId,
      model: "claude",
      label: "Main Claude Architect",
      role: "liaison",
      state: trafficStateFor({ now, activeObservedAt: claudeRootActiveAt }),
      evidenceClass: claudeRootActiveAt > 0 ? "LIAISON_REPORTED" : "STATUS_UNVERIFIED",
      task: "Claude lane coordination and critical-path routing",
      backgroundActivity:
        claudeRootActiveAt > 0
          ? "Fresh liaison report; execution proof incomplete"
          : "Liaison state unverified",
      detail:
        claudeRootActiveAt > 0
          ? "The environment names the liaison, but does not prove advancing coordination."
          : "An open Claude application is not active-lane evidence.",
      evidenceRef: claudeRootActiveAt > 0 ? "Claude liaison report" : "No evidence",
      evidenceAt: claudeRootActiveAt,
      blocker:
        claudeRootActiveAt > 0
          ? "Verified advancing coordination samples are absent."
          : "Fresh liaison evidence is absent.",
      nextAction:
        claudeRootActiveAt > 0
          ? "Supply a verified dual-sample liaison receipt."
          : "Obtain a fresh liaison observation.",
      terminalCondition: "All Claude child receipts routed or handed off",
      now,
    }),
  );
  for (const observation of claudeObservations) {
    const reportedAt = activeEvidence.ids.has(observation.spec.id) ? activeEvidence.observedAt : 0;
    const terminalObservedAt = observation.terminal?.evidenceAt ?? 0;
    const reportAfterTerminal = reportedAt > terminalObservedAt;
    const state: TrafficState = trafficStateFor({
      now,
      activeObservedAt: reportedAt,
      terminalObservedAt,
    });
    const isTerminal = state === "red";
    lanes.push(
      trafficLane({
        id: observation.spec.id,
        model: "claude",
        label: observation.spec.label,
        role: "agency",
        state,
        evidenceClass: reportAfterTerminal
          ? "LIAISON_REPORTED"
          : isTerminal
            ? (observation.terminal?.evidenceClass ?? "DIRECTLY_OBSERVED")
            : observation.registeredAt > 0
              ? "DIRECTLY_OBSERVED"
              : "STATUS_UNVERIFIED",
        task: observation.spec.task,
        backgroundActivity: reportAfterTerminal
          ? "Fresh liaison report; execution proof incomplete"
          : isTerminal
            ? "Terminal artifact held; no evidenced refill"
            : observation.registeredAt > 0
              ? "Queued or waiting; execution unverified"
              : "No current activity evidence",
        detail: reportAfterTerminal
          ? "A newer liaison report exists, but no verified occupant, scope, checkpoint, or progress pair is present."
          : isTerminal
            ? (observation.terminal?.detail ?? "Terminal artifact and sidecar verified.")
            : observation.registeredAt > 0
              ? "The lane is registered, but registration is not execution."
              : "No registration or current execution evidence was found.",
        evidenceRef: reportAfterTerminal
          ? "Claude liaison report"
          : isTerminal
            ? `Claude ${observation.spec.id} artifact and sidecar`
            : observation.registeredAt > 0
              ? `Claude ${observation.spec.id} registration`
              : "No evidence",
        evidenceAt: reportAfterTerminal
          ? reportedAt
          : terminalObservedAt || observation.registeredAt,
        blocker: reportAfterTerminal
          ? "Verified dual-sample execution evidence is absent."
          : isTerminal
            ? "No newer nonoverlapping refill has begun."
            : "No current running receipt.",
        nextAction: reportAfterTerminal
          ? "Supply a verified dual-sample runtime receipt."
          : isTerminal
            ? "Preserve the receipt and assign a distinct refill."
            : "Start the queued scope only at a safe atomic boundary.",
        terminalCondition: "Verified task artifact and SHA-256 sidecar",
        now,
      }),
    );
  }

  const grokRootId = "MAIN_GROK_ARCHITECT";
  const grokRootExplicitAt = activeEvidence.ids.has(grokRootId) ? activeEvidence.observedAt : 0;
  lanes.push(
    trafficLane({
      id: grokRootId,
      model: "grok",
      label: "Main Grok Architect",
      role: "liaison",
      state: trafficStateFor({ now, activeObservedAt: grokRootExplicitAt }),
      evidenceClass: grokRootExplicitAt > 0 ? "LIAISON_REPORTED" : "STATUS_UNVERIFIED",
      task: "Grok lane coordination and receipt routing",
      backgroundActivity:
        grokRootExplicitAt > 0
          ? "Fresh liaison report; execution proof incomplete"
          : "Liaison state stale",
      detail:
        grokRootExplicitAt > 0
          ? "The environment names the liaison, but terminal receipts do not prove current activity."
          : "The last Grok liaison evidence is absent or stale.",
      evidenceRef: grokRootExplicitAt > 0 ? "Grok liaison report" : "No current evidence",
      evidenceAt: grokRootExplicitAt,
      blocker:
        grokRootExplicitAt > 0
          ? "Verified advancing coordination samples are absent."
          : "Fresh liaison evidence is absent.",
      nextAction:
        grokRootExplicitAt > 0
          ? "Supply a verified dual-sample liaison receipt."
          : "Obtain a current Grok liaison observation.",
      terminalCondition: "All Grok child receipts routed or handed off",
      now,
    }),
  );
  for (let index = 1; index <= 15; index += 1) {
    const id = `GROK_OPEN_AGENCY_${index}`;
    const terminal = grokObservation?.terminalByLane.get(id);
    const reportedAt = activeEvidence.ids.has(id) ? activeEvidence.observedAt : 0;
    const terminalObservedAt = terminal?.evidenceAt ?? 0;
    const reportAfterTerminal = reportedAt > terminalObservedAt;
    const state: TrafficState = trafficStateFor({
      now,
      activeObservedAt: reportedAt,
      terminalObservedAt,
    });
    const isTerminal = state === "red";
    lanes.push(
      trafficLane({
        id,
        model: "grok",
        label: `Grok agency lane ${index}`,
        role: "agency",
        state,
        evidenceClass: reportAfterTerminal
          ? "LIAISON_REPORTED"
          : isTerminal
            ? (terminal?.evidenceClass ?? "DIRECTLY_OBSERVED")
            : "STATUS_UNVERIFIED",
        task: terminal?.task ?? "Awaiting a bounded critical-path assignment",
        backgroundActivity: reportAfterTerminal
          ? "Fresh liaison report; execution proof incomplete"
          : isTerminal
            ? "Terminal receipt held; no evidenced refill"
            : "No current activity evidence",
        detail: reportAfterTerminal
          ? "A newer liaison report exists, but no verified occupant, scope, checkpoint, or progress pair is present."
          : isTerminal
            ? (terminal?.detail ?? "Terminal receipt held.")
            : "No current running evidence exists for this lane.",
        evidenceRef: reportAfterTerminal
          ? "Grok liaison report"
          : isTerminal
            ? "Latest observed Grok terminal receipt"
            : "No current evidence",
        evidenceAt: reportAfterTerminal ? reportedAt : terminalObservedAt,
        blocker: reportAfterTerminal
          ? "Verified dual-sample execution evidence is absent."
          : isTerminal
            ? "No newer nonoverlapping refill has begun."
            : "Fresh execution evidence is absent.",
        nextAction: reportAfterTerminal
          ? "Supply a verified dual-sample runtime receipt."
          : isTerminal
            ? "Preserve the receipt and start only a distinct bounded refill."
            : "Assign a bounded nonoverlapping critical-path scope.",
        terminalCondition: "Verified bounded artifact and terminal receipt",
        now,
      }),
    );
  }

  const orderedLanes = [
    ...lanes.filter((lane) => lane.model === "codex"),
    ...lanes.filter((lane) => lane.model === "claude"),
    ...lanes.filter((lane) => lane.model === "grok"),
  ];
  const totals = trafficTotalsFor(orderedLanes);
  return {
    evidenceCutoff: new Date(now).toISOString(),
    health:
      totals.green === totals.total
        ? "fully-green"
        : totals.red === totals.total
          ? "halted"
          : totals.red > 0
            ? "degraded"
            : "healthy-with-waiting",
    lanes: orderedLanes,
    totals,
  };
}

export function canonicalTrafficLaneIds(): Set<string> {
  return new Set([
    ...CODEX_LANE_SPECS.map((lane) => lane.id),
    "MAIN_CLAUDE_ARCHITECT",
    ...CLAUDE_LANE_SPECS.map((lane) => lane.id),
    "MAIN_GROK_ARCHITECT",
    ...Array.from({ length: 15 }, (_, index) => `GROK_OPEN_AGENCY_${index + 1}`),
  ]);
}

function parseActiveLaneEvidence(
  rawIds: string | undefined,
  rawObservedAt: string | undefined,
  allowedIds: Set<string>,
  now: number,
): ActiveLaneEvidence {
  if (!rawIds || rawIds.length > 4_096 || !rawObservedAt || rawObservedAt.length > 64) {
    return { ids: new Set(), observedAt: 0 };
  }
  const observedAt = Date.parse(rawObservedAt);
  if (
    !Number.isFinite(observedAt) ||
    observedAt <= 0 ||
    observedAt > now + 60_000 ||
    now - observedAt > FRESH_ACTIVE_LANE_MS
  ) {
    return { ids: new Set(), observedAt: 0 };
  }
  const ids = new Set(
    rawIds
      .split(",")
      .map((value) => value.trim())
      .filter((value) => allowedIds.has(value)),
  );
  return { ids, observedAt };
}

function trafficLane(
  input: Omit<TrafficLane, "evidenceAt" | "evidenceAgeSeconds"> & {
    evidenceAt: number;
    now: number;
  },
): TrafficLane {
  const { evidenceAt, now, ...lane } = input;
  return {
    ...lane,
    evidenceAt: new Date(evidenceAt || 0).toISOString(),
    evidenceAgeSeconds: evidenceAt > 0 ? Math.max(0, Math.round((now - evidenceAt) / 1_000)) : 0,
  };
}

function trafficTotalsFor(lanes: TrafficLane[]): OperationsTrafficSnapshot["totals"] {
  const byModel = {
    codex: trafficModelTotals(lanes, "codex"),
    claude: trafficModelTotals(lanes, "claude"),
    grok: trafficModelTotals(lanes, "grok"),
  };
  return {
    total: 45,
    green: lanes.filter((lane) => lane.state === "green").length,
    yellow: lanes.filter((lane) => lane.state === "yellow").length,
    red: lanes.filter((lane) => lane.state === "red").length,
    byModel,
  };
}

function trafficModelTotals(
  lanes: TrafficLane[],
  model: TrafficLane["model"],
): { total: number; green: number; yellow: number; red: number } {
  const modelLanes = lanes.filter((lane) => lane.model === model);
  return {
    total: modelLanes.length,
    green: modelLanes.filter((lane) => lane.state === "green").length,
    yellow: modelLanes.filter((lane) => lane.state === "yellow").length,
    red: modelLanes.filter((lane) => lane.state === "red").length,
  };
}

export function parseClaudeTerminalArtifact(
  source: string,
  expected: { laneId: string; task: string },
  now = Date.now(),
): { recordedAt: number; disposition: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const recordedAt = parseBoundedTimestamp(parsed.recordedAt);
  const disposition = stringValue(parsed.terminalDisposition);
  if (
    parsed.schemaVersion !== 1 ||
    parsed.kind !== "agng.claude.lane.terminal.v1" ||
    parsed.laneId !== expected.laneId ||
    parsed.task !== expected.task ||
    typeof parsed.baseRevision !== "string" ||
    !/^[0-9a-f]{7,64}$/u.test(parsed.baseRevision) ||
    !disposition ||
    !CLAUDE_TERMINAL_DISPOSITIONS.has(disposition) ||
    recordedAt <= 0 ||
    recordedAt > now + 60_000 ||
    typeof parsed.sourceBindingDigest !== "string" ||
    !/^[0-9a-f]{64}$/u.test(parsed.sourceBindingDigest)
  ) {
    return undefined;
  }
  return { recordedAt, disposition };
}

async function loadClaudeLaneEvidence(spec: ClaudeLaneSpec): Promise<{
  spec: ClaudeLaneSpec;
  registeredAt: number;
  terminal?: TerminalLaneEvidence;
}> {
  const root = join(CLAUDE_EVIDENCE_ROOT, spec.directory);
  const registration = await verifiedJsonPair(join(root, "LANE_REGISTRATION.v1.json"));
  const terminalPair = await verifiedJsonPair(join(root, spec.artifact));
  const terminal = terminalPair
    ? parseClaudeTerminalArtifact(terminalPair.source, { laneId: spec.id, task: spec.task })
    : undefined;
  return {
    spec,
    registeredAt: registration?.observedAt ?? 0,
    ...(terminal
      ? {
          terminal: {
            evidenceAt: terminal.recordedAt,
            evidenceClass: "DIRECTLY_OBSERVED" as const,
            task: spec.task,
            detail: `The artifact bytes, semantic terminal schema, source binding, and sidecar validate with disposition ${terminal.disposition}; no newer refill is evidenced.`,
          },
        }
      : {}),
  };
}

export function compareGrokReceiptCandidates(
  left: { path: string; observedAt: number; recordedAt: number; toolCount: number },
  right: { path: string; observedAt: number; recordedAt: number; toolCount: number },
): number {
  const effectiveAtDelta =
    (right.recordedAt || right.observedAt) - (left.recordedAt || left.observedAt);
  if (effectiveAtDelta !== 0) return effectiveAtDelta;
  const observedAtDelta = right.observedAt - left.observedAt;
  if (observedAtDelta !== 0) return observedAtDelta;
  const toolCountDelta = right.toolCount - left.toolCount;
  if (toolCountDelta !== 0) return toolCountDelta;
  return left.path.localeCompare(right.path);
}

export function isGrokTerminalDisposition(value: string): boolean {
  return GROK_TERMINAL_DISPOSITIONS.has(value);
}

async function loadGrokActivationObservation(): Promise<GrokActivationObservation | undefined> {
  const now = Date.now();
  const pairs = (
    await Promise.all(
      [
        GROK_ACTIVATION_008_RECEIPT,
        GROK_UI_DASHBOARD_RECEIPT,
        GROK_UI_DASHBOARD_FINAL_AUDIT_RECEIPT,
        GROK_UI_DASHBOARD_WAVE_3_RECEIPT,
        GROK_UI_DASHBOARD_WAVE_4_RECEIPT,
      ].map(async (path) => {
        const pair = await verifiedJsonPair(path);
        if (!pair) return undefined;
        let parsed: unknown;
        try {
          parsed = JSON.parse(pair.source);
        } catch {
          return undefined;
        }
        if (!isRecord(parsed)) return undefined;
        const parsedRecordedAt = parseBoundedTimestamp(parsed.recordedAt);
        const recordedAt =
          parsedRecordedAt > 0 && parsedRecordedAt <= now + 60_000 ? parsedRecordedAt : 0;
        const sampleB = isRecord(parsed.sampleB) ? parsed.sampleB : undefined;
        const toolCount =
          typeof sampleB?.toolCount === "number" &&
          Number.isSafeInteger(sampleB.toolCount) &&
          sampleB.toolCount >= 0
            ? sampleB.toolCount
            : 0;
        return { ...pair, path, recordedAt, toolCount };
      }),
    )
  )
    .filter(
      (
        pair,
      ): pair is {
        observedAt: number;
        source: string;
        path: string;
        recordedAt: number;
        toolCount: number;
      } => Boolean(pair),
    )
    .sort(compareGrokReceiptCandidates);
  const pair = pairs[0];
  if (!pair) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(pair.source);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const recordedAt = pair.recordedAt || pair.observedAt;
  const currentPostTerminalGreenCount =
    typeof parsed.currentPostTerminalGreenCount === "number"
      ? parsed.currentPostTerminalGreenCount
      : 0;
  const terminalByLane = new Map<string, TerminalLaneEvidence>();
  const children = Array.isArray(parsed.children) ? parsed.children.slice(0, 15) : [];
  for (const child of children) {
    if (!isRecord(child)) continue;
    const laneNumber =
      typeof child.lane === "number" && Number.isInteger(child.lane) ? child.lane : 0;
    const agency =
      stringValue(child.agency) ??
      (laneNumber >= 1 && laneNumber <= 15 ? `GROK_OPEN_AGENCY_${laneNumber}` : undefined);
    const state = stringValue(child.currentPostTerminalState) ?? "";
    if (!agency || !/^GROK_OPEN_AGENCY_(?:[1-9]|1[0-5])$/u.test(agency)) continue;
    if (!isGrokTerminalDisposition(state)) continue;
    const task = boundedIdentifier(child.task, "Activation-008 bounded task");
    const sampleB = isRecord(child.sampleB) ? child.sampleB : undefined;
    const evidenceAt = parseBoundedTimestamp(sampleB?.timestamp) || recordedAt;
    terminalByLane.set(agency, {
      evidenceAt,
      evidenceClass: "DIRECTLY_OBSERVED",
      task,
      detail: `${basename(pair.path)} reports this lane terminal with no newer refill; the report is not treated as authority or milestone proof.`,
    });
  }
  return { recordedAt, currentPostTerminalGreenCount, terminalByLane };
}

async function verifiedJsonPair(
  jsonPath: string,
): Promise<{ observedAt: number; source: string } | undefined> {
  const [jsonStats, sidecarStats] = await Promise.all([
    statOrUndefined(jsonPath),
    statOrUndefined(`${jsonPath}.sha256`),
  ]);
  if (
    !jsonStats?.isFile() ||
    !sidecarStats?.isFile() ||
    jsonStats.size > 3_000_000 ||
    sidecarStats.size > 512
  ) {
    return undefined;
  }
  const [source, sidecar] = await Promise.all([
    readTextOrEmpty(jsonPath, 3_000_000),
    readTextOrEmpty(`${jsonPath}.sha256`, 512),
  ]);
  const expected = /^([0-9a-f]{64})(?:\s|$)/u.exec(sidecar.trim())?.[1];
  if (!expected) return undefined;
  const actual = createHash("sha256").update(source, "utf8").digest("hex");
  if (actual !== expected) return undefined;
  return { observedAt: Math.max(jsonStats.mtimeMs, sidecarStats.mtimeMs), source };
}

function parseBoundedTimestamp(value: unknown): number {
  if (typeof value !== "string" || value.length > 64) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function boundedIdentifier(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 160) return fallback;
  return /^[A-Za-z0-9_.: -]+$/u.test(value) ? value : fallback;
}

function parsePublicCheckpoint(source: string): PublicCheckpointObservation {
  const fallback: PublicCheckpointObservation = {
    local: "",
    cloud: "",
    blockchain: "",
    integration: "",
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return fallback;
  }
  if (!isRecord(parsed) || !isRecord(parsed.highestAcceptedCheckpoints)) return fallback;
  const checkpoints = parsed.highestAcceptedCheckpoints;
  return {
    local: boundedIdentifier(checkpoints.local, ""),
    cloud: boundedIdentifier(checkpoints.cloud, ""),
    blockchain: boundedIdentifier(checkpoints.blockchain, ""),
    integration: boundedIdentifier(checkpoints.integration, ""),
  };
}

async function resolveRepositoryRoot(): Promise<string> {
  const configured = process.env.AGNG_HANDSHAKE_REPOSITORY_ROOT;
  if (configured) return resolve(configured);
  return (await git(process.cwd(), ["rev-parse", "--show-toplevel"])).trim();
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT,
    timeout: 4_000,
  });
  return stdout;
}

function markdownSection(source: string, heading: string): string {
  const marker = `## ${heading}`;
  const start = source.indexOf(marker);
  if (start < 0) return "";
  const bodyStart = start + marker.length;
  const next = source.indexOf("\n## ", bodyStart);
  return source.slice(bodyStart, next < 0 ? undefined : next);
}

function tableCells(line: string): string[] {
  if (!line.trim().startsWith("|")) return [];
  return line
    .trim()
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split("|")
    .map((cell) => cell.trim());
}

function stripMarkdown(value: string): string {
  return value.replaceAll("`", "").replace(/\s+/gu, " ").trim();
}

async function readTextOrEmpty(path: string, maxBytes = 1_000_000): Promise<string> {
  try {
    const stats = await stat(path);
    if (!stats.isFile() || stats.size > maxBytes) return "";
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

async function statOrUndefined(path: string) {
  try {
    return await stat(path);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
