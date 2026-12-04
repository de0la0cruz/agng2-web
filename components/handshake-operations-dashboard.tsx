"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { api } from "../lib/client-api";
import type {
  HandshakeActivity,
  HandshakeOperationsSnapshot,
  HandshakeProviderLane,
  OperationsMilestone,
} from "../lib/handshake-operations-types";

type WorktreeFilter = "all" | "live" | "idle";

const activityOrder: Record<HandshakeActivity, number> = {
  writing: 0,
  auditing: 1,
  planning: 2,
  waiting: 3,
  idle: 4,
};

export function HandshakeOperationsDashboard() {
  const [snapshot, setSnapshot] = useState<HandshakeOperationsSnapshot | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<WorktreeFilter>("all");

  useEffect(() => {
    let active = true;
    const load = (): void => {
      void api<HandshakeOperationsSnapshot>("/api/operations/handshakes")
        .then((value) => {
          if (!active) return;
          setSnapshot(value);
          setError("");
        })
        .catch((caught: unknown) => {
          if (!active) return;
          setError(caught instanceof Error ? caught.message : "Could not read local status.");
        });
    };
    load();
    const timer = window.setInterval(load, 3_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const worktrees = useMemo(
    () =>
      (snapshot?.lanes.flatMap((lane) => lane.worktrees) ?? [])
        .filter((worktree) => {
          if (filter === "live") return worktree.activity !== "idle";
          if (filter === "idle") return worktree.activity === "idle";
          return true;
        })
        .sort(
          (left, right) =>
            activityOrder[left.activity] - activityOrder[right.activity] ||
            left.id.localeCompare(right.id),
        ),
    [filter, snapshot],
  );

  return (
    <div className="handshake-ops" aria-busy={!snapshot && !error}>
      <nav className="ops-subnav" aria-label="Operations dashboard pages">
        <Link className="ops-subnav-link active" href="/handshake-ops" aria-current="page">
          Critical path
        </Link>
        <Link className="ops-subnav-link" href="/handshake-ops/lanes">
          45-lane traffic
        </Link>
      </nav>

      <section className="ops-summary" aria-live="polite">
        <SummaryMetric
          label="Worktrees"
          value={snapshot ? String(snapshot.totals.worktrees) : "—"}
          detail={
            snapshot
              ? `${snapshot.totals.live} live · ${snapshot.totals.idle} idle`
              : "Reading disk"
          }
        />
        <SummaryMetric
          label="Active pens"
          value={snapshot ? String(snapshot.totals.activePens) : "—"}
          detail={
            snapshot
              ? `${snapshot.totals.verifiedTranches} verified source tranches`
              : "Durable lease evidence only"
          }
        />
        <SummaryMetric
          label="Canonical gates"
          value={snapshot ? `${snapshot.totals.completedGates}/${snapshot.totals.totalGates}` : "—"}
          detail={
            snapshot
              ? `${snapshot.totals.completedExecutionTasks}/${snapshot.totals.totalExecutionTasks} shared execution tasks closed`
              : "Pairwise receipt predicates only"
          }
        />
        <SummaryMetric
          label="Coordination"
          value={snapshot?.coordinationStatus ?? "loading"}
          detail={snapshot ? `Refreshed ${formatAge(snapshot.generatedAt)}` : "Reading live plan"}
          tone={snapshot?.coordinationStatus === "stale" ? "warning" : "normal"}
        />
      </section>

      {error ? (
        <div className="notice warning" role="alert">
          {error} The last verified snapshot remains visible.
        </div>
      ) : null}

      <section className="milestone-section" aria-labelledby="critical-path-funnel-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Evidence-bound dependency ladder</p>
            <h2 id="critical-path-funnel-heading">Critical-path funnel</h2>
            <p>
              Terminal progress counts verified predicates only. Active work is shown separately and
              never promoted into a milestone.
            </p>
          </div>
          <div className="milestone-count" aria-label="Eight tracked milestones">
            8 milestones
          </div>
        </div>

        <div className="milestone-grid">
          {snapshot?.milestones.map((milestone) => (
            <MilestoneCard
              evidenceAt={snapshot.sourceUpdatedAt}
              key={milestone.id}
              milestone={milestone}
            />
          )) ??
            Array.from({ length: 8 }, (_, index) => (
              <div className="milestone-card milestone-skeleton" aria-hidden="true" key={index} />
            ))}
        </div>
      </section>

      <section className="provider-lanes" aria-label="Handshake provider lanes">
        {snapshot?.lanes.map((lane) => <ProviderLane key={lane.provider} lane={lane} />) ?? (
          <>
            <LaneSkeleton />
            <LaneSkeleton />
            <LaneSkeleton />
          </>
        )}
      </section>

      <section className="worktree-section" aria-labelledby="worktree-activity-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Local drive topology</p>
            <h2 id="worktree-activity-heading">Worktree activity</h2>
            <p>
              Live means a fresh pen, audit, or critical-planning receipt. Dirty files alone never
              count as activity.
            </p>
          </div>
          <div className="ops-filter" role="group" aria-label="Filter worktrees">
            {(["all", "live", "idle"] as const).map((value) => (
              <button
                className="ops-filter-button"
                aria-pressed={filter === value}
                key={value}
                onClick={() => setFilter(value)}
                type="button"
              >
                {value}
              </button>
            ))}
          </div>
        </div>

        <div className="worktree-grid">
          {worktrees.map((worktree) => (
            <article className="worktree-card" key={`${worktree.provider}:${worktree.id}`}>
              <div className="worktree-card-top">
                <span className={`activity-badge ${worktree.activity}`}>
                  <span aria-hidden="true" />
                  {worktree.activityLabel}
                </span>
                <span className={`tree-state ${worktree.clean ? "clean" : "dirty"}`}>
                  {worktree.clean ? "clean" : `${worktree.dirtyFiles} changed`}
                </span>
              </div>
              <div className="provider-kicker">{worktree.provider}</div>
              <h3>{worktree.id}</h3>
              <p className="worktree-task">{worktree.task}</p>
              <dl className="worktree-meta">
                <div>
                  <dt>Branch</dt>
                  <dd>{worktree.branch}</dd>
                </div>
                <div>
                  <dt>HEAD</dt>
                  <dd>{worktree.head.slice(0, 9)}</dd>
                </div>
                <div>
                  <dt>Evidence</dt>
                  <dd>{formatAge(worktree.lastEvidenceAt)}</dd>
                </div>
              </dl>
            </article>
          ))}
          {snapshot && worktrees.length === 0 ? (
            <div className="ops-empty">No worktrees match this filter.</div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function MilestoneCard({
  milestone,
  evidenceAt,
}: {
  milestone: OperationsMilestone;
  evidenceAt: string;
}) {
  const readinessPercent =
    milestone.total === 0 ? 0 : Math.round((milestone.active / milestone.total) * 100);
  const evidenceClasses = [
    ...new Set(milestone.criteria.map((criterion) => criterion.evidenceClass)),
  ];
  const statusLabel = `${milestone.state.charAt(0).toUpperCase()}${milestone.state.slice(1)}`;

  return (
    <article className={`milestone-card ${milestone.state}`}>
      <div className="milestone-card-heading">
        <div className="milestone-title">
          <span className="milestone-icon" aria-hidden="true">
            {milestone.symbol}
          </span>
          <div>
            <div className="provider-kicker">Milestone</div>
            <h3>{milestone.label}</h3>
          </div>
        </div>
        <span className={`milestone-status ${milestone.state}`}>
          <span aria-hidden="true" />
          {statusLabel}
        </span>
      </div>

      <div className="milestone-progress-label">
        <span>Terminal verification</span>
        <strong>
          {milestone.verified}/{milestone.total}
        </strong>
      </div>
      <div
        className="milestone-progress"
        role="progressbar"
        aria-label={`${milestone.label} terminal verification`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={milestone.percentComplete}
        aria-valuetext={`${milestone.verified} of ${milestone.total} terminal predicates verified`}
      >
        <span
          className="complete"
          style={{ width: `${milestone.percentComplete}%` }}
          aria-hidden="true"
        />
      </div>

      <div className="milestone-readiness-label">
        <span>Active readiness</span>
        <strong>
          {milestone.active}/{milestone.total}
        </strong>
      </div>
      <div
        className="milestone-readiness"
        aria-label={`${milestone.label} active readiness: ${milestone.active} of ${milestone.total}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={readinessPercent}
        aria-valuetext={`${milestone.active} of ${milestone.total} predicates have nonterminal activity`}
      >
        <span style={{ width: `${readinessPercent}%` }} aria-hidden="true" />
      </div>

      <dl className="milestone-detail">
        <div>
          <dt>Current blocker</dt>
          <dd>{milestone.currentBlocker}</dd>
        </div>
        <div>
          <dt>Next action</dt>
          <dd>{milestone.nextAction}</dd>
        </div>
      </dl>

      <div className="milestone-evidence">
        <span>Live-plan source</span>
        <strong>
          {evidenceClasses.length > 0 ? evidenceClasses.join(" + ") : "STATUS_UNVERIFIED"}
        </strong>
        <time dateTime={evidenceAt}>{formatAge(evidenceAt)}</time>
      </div>

      <details className="milestone-criteria">
        <summary>Evidence criteria · {milestone.blocked} blocked</summary>
        <div className="gate-list">
          {milestone.criteria.map((criterion) => (
            <div className="gate-row" key={criterion.id}>
              <span className={`gate-state ${criterion.state}`} aria-hidden="true" />
              <strong>{criterion.id}</strong>
              <div>
                <span>
                  {criterion.label} · {criterion.state}
                </span>
                <small>
                  {criterion.evidenceClass} · {criterion.detail}
                </small>
              </div>
            </div>
          ))}
        </div>
      </details>
    </article>
  );
}

function ProviderLane({ lane }: { lane: HandshakeProviderLane }) {
  const activePercent =
    lane.progress.total === 0 ? 0 : Math.round((lane.progress.active / lane.progress.total) * 100);
  const progressNoun = lane.progressKind === "canonical" ? "canonical gates" : "execution tasks";
  return (
    <article className={`provider-lane ${lane.provider}`}>
      <div className="provider-lane-heading">
        <div>
          <div className="provider-kicker">{lane.label} lane</div>
          <h2>{lane.handshake}</h2>
        </div>
        <span className={`activity-badge ${lane.activity}`}>
          <span aria-hidden="true" />
          {lane.activity}
        </span>
      </div>
      <div className="lane-progress-label">
        <strong>
          {lane.progress.completed}/{lane.progress.total} {progressNoun} closed
        </strong>
        <span>
          {lane.progress.percentComplete}% · {lane.progress.remainingBlockers} remain
        </span>
      </div>
      <div
        className="lane-progress"
        role="progressbar"
        aria-label={`${lane.label} ${progressNoun} complete`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={lane.progress.percentComplete}
        aria-valuetext={`${lane.progress.completed} of ${lane.progress.total} ${progressNoun} closed`}
      >
        <span
          className="complete"
          style={{ width: `${lane.progress.percentComplete}%` }}
          aria-hidden="true"
        />
      </div>
      {lane.progress.completed === 0 && lane.verifiedTranches > 0 ? (
        <div className="progress-context">
          <strong>0 terminal gates does not mean 0 work.</strong>
          <span>
            {lane.verifiedTranches} verified source{" "}
            {lane.verifiedTranches === 1 ? "tranche is" : "tranches are"} preserved below; the
            yellow bar tracks the currently active gate evidence.
          </span>
        </div>
      ) : null}
      <div className="lane-flow-label">
        <span>In-flight gate coverage</span>
        <strong>
          {lane.progress.active}/{lane.progress.total}
        </strong>
      </div>
      <div
        className="lane-flow"
        aria-label={`${lane.label} in-flight gate coverage`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={activePercent}
        aria-valuetext={`${lane.progress.active} of ${lane.progress.total} gates have nonterminal activity`}
      >
        <span style={{ width: `${activePercent}%` }} aria-hidden="true" />
      </div>
      <div className="lane-stats">
        <div>
          <span>Pens</span>
          <strong>{lane.activePens}</strong>
        </div>
        <div>
          <span>Agents</span>
          <strong>{lane.activeAgents}</strong>
        </div>
        <div>
          <span>Verified work</span>
          <strong>{lane.verifiedTranches} tranches</strong>
        </div>
      </div>
      <div className="next-action">
        <span>Next verified action</span>
        <strong>{lane.nextAction}</strong>
      </div>
      <details>
        <summary>Gate ledger</summary>
        <div className="gate-list">
          {lane.gates.map((gate) => (
            <div className="gate-row" key={gate.id}>
              <span className={`gate-state ${gate.state}`} aria-hidden="true" />
              <strong>{gate.id}</strong>
              <div>
                <span>
                  {gate.label} · {gate.state}
                </span>
                <small>{gate.detail}</small>
              </div>
            </div>
          ))}
        </div>
      </details>
    </article>
  );
}

function SummaryMetric({
  label,
  value,
  detail,
  tone = "normal",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "normal" | "warning";
}) {
  return (
    <div className={`ops-metric ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function LaneSkeleton() {
  return <div className="provider-lane lane-skeleton" aria-hidden="true" />;
}

function formatAge(value: string): string {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp) || timestamp < Date.UTC(2000, 0, 1)) return "never observed";
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 5_000) return "just now";
  if (elapsed < 60_000) return `${Math.floor(elapsed / 1_000)}s ago`;
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return `${Math.floor(elapsed / 86_400_000)}d ago`;
}
