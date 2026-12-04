"use client";

import { useEffect, useMemo, useState } from "react";

import { api } from "../lib/client-api";
import type {
  HandshakeOperationsSnapshot,
  TrafficLane,
  TrafficState,
} from "../lib/handshake-operations-types";

type TrafficFilter = "all" | TrafficState;

const modelOrder = ["codex", "claude", "grok"] as const;
const modelLabels = {
  codex: "Codex",
  claude: "Claude",
  grok: "Grok",
} as const;
const configuredLaneCounts = {
  codex: 4,
  claude: 25,
  grok: 16,
} as const;
const trafficFilters: TrafficFilter[] = ["all", "green", "yellow", "red"];

export function LaneTrafficDashboard() {
  const [snapshot, setSnapshot] = useState<HandshakeOperationsSnapshot | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<TrafficFilter>("all");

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
          setError(caught instanceof Error ? caught.message : "Could not read lane traffic.");
        });
    };

    load();
    const timer = window.setInterval(load, 3_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const groupedLanes = useMemo(() => {
    const lanes = snapshot?.traffic.lanes ?? [];
    return modelOrder.map((model) => {
      const all = lanes.filter((lane) => lane.model === model);
      return {
        model,
        all,
        visible: all.filter((lane) => filter === "all" || lane.state === filter),
      };
    });
  }, [filter, snapshot]);

  const laneCount = snapshot?.traffic.lanes.length ?? 0;
  const laneIntegrityIssues = useMemo(() => {
    const lanes = snapshot?.traffic.lanes ?? [];
    if (lanes.length === 0) return [];
    const issues: string[] = [];
    if (new Set(lanes.map((lane) => lane.id)).size !== lanes.length) {
      issues.push("duplicate lane identifiers");
    }
    for (const model of modelOrder) {
      const count = lanes.filter((lane) => lane.model === model).length;
      if (count !== configuredLaneCounts[model]) {
        issues.push(`${modelLabels[model]} ${count}/${configuredLaneCounts[model]}`);
      }
    }
    return issues;
  }, [snapshot]);

  return (
    <div className="traffic-dashboard" aria-busy={!snapshot && !error}>
      <section className="traffic-summary" aria-live="polite">
        <TrafficMetric
          label="Configured lanes"
          value={snapshot ? `${laneCount}/45` : "—"}
          detail="4 Codex · 25 Claude · 16 Grok"
        />
        <TrafficMetric
          label="Green"
          value={snapshot ? String(snapshot.traffic.totals.green) : "—"}
          detail="Current productive execution only"
          tone="green"
        />
        <TrafficMetric
          label="Yellow"
          value={snapshot ? String(snapshot.traffic.totals.yellow) : "—"}
          detail="Waiting, queued, stale, or unverified"
          tone="yellow"
        />
        <TrafficMetric
          label="Red"
          value={snapshot ? String(snapshot.traffic.totals.red) : "—"}
          detail="Stopped, failed, unassigned, or terminal-held without newer refill"
          tone="red"
        />
      </section>

      <section className="traffic-control-bar" aria-label="Lane traffic controls">
        <div>
          <span>Petri-dish health</span>
          <strong>{snapshot ? humanize(snapshot.traffic.health) : "Reading evidence"}</strong>
          <small>
            {snapshot
              ? `Evidence cutoff ${formatTimestamp(snapshot.traffic.evidenceCutoff)}`
              : "No lane is green until current evidence is loaded."}
          </small>
        </div>
        <div className="ops-filter traffic-filter" role="group" aria-label="Filter lane traffic">
          {trafficFilters.map((value) => (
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
      </section>

      {error ? (
        <div className="notice warning" role="alert">
          {error} The last verified snapshot remains visible.
        </div>
      ) : null}

      {snapshot && (laneCount !== 45 || laneIntegrityIssues.length > 0) ? (
        <div className="notice warning" role="alert">
          The source returned {laneCount}/45 lanes
          {laneIntegrityIssues.length > 0 ? ` with ${laneIntegrityIssues.join(", ")}` : ""}. Missing
          or duplicate lanes were not invented; they remain an upstream evidence defect.
        </div>
      ) : null}

      <div className="traffic-model-groups">
        {snapshot ? (
          groupedLanes.map(({ model, all, visible }) => (
            <TrafficModelGroup
              allLanes={all}
              filter={filter}
              key={model}
              model={model}
              visibleLanes={visible}
            />
          ))
        ) : (
          <TrafficSkeleton />
        )}
      </div>

      <p className="traffic-truth-note">
        Green requires current execution or evidenced liaison coordination. Assignment, queueing, an
        open application, and a terminal receipt do not establish present activity.
      </p>
    </div>
  );
}

function TrafficModelGroup({
  allLanes,
  filter,
  model,
  visibleLanes,
}: {
  allLanes: TrafficLane[];
  filter: TrafficFilter;
  model: (typeof modelOrder)[number];
  visibleLanes: TrafficLane[];
}) {
  const headingId = `traffic-${model}-heading`;
  const counts = countStates(allLanes);

  return (
    <section className={`traffic-model-group ${model}`} aria-labelledby={headingId}>
      <div className="traffic-model-heading">
        <div>
          <p className="provider-kicker">{modelLabels[model]} domain</p>
          <h2 id={headingId}>
            {modelLabels[model]} · {allLanes.length}/{configuredLaneCounts[model]} lanes
          </h2>
        </div>
        <div className="traffic-model-counts" aria-label={`${modelLabels[model]} lane counts`}>
          <TrafficCount state="green" value={counts.green} />
          <TrafficCount state="yellow" value={counts.yellow} />
          <TrafficCount state="red" value={counts.red} />
        </div>
      </div>

      <div className="traffic-lane-grid">
        {visibleLanes.map((lane) => (
          <TrafficLaneCard key={lane.id} lane={lane} />
        ))}
        {visibleLanes.length === 0 ? (
          <div className="ops-empty traffic-empty">
            No {modelLabels[model]} lanes match the {filter} filter.
          </div>
        ) : null}
      </div>
    </section>
  );
}

function TrafficLaneCard({ lane }: { lane: TrafficLane }) {
  return (
    <article className={`traffic-lane-card ${lane.model} ${lane.state}`}>
      <div className="traffic-lane-card-top">
        <span className={`traffic-state ${lane.state}`}>
          <span aria-hidden="true" />
          {lane.state}
        </span>
        <span className="traffic-evidence-class">{humanize(lane.evidenceClass)}</span>
      </div>

      <p className="provider-kicker">{lane.role}</p>
      <h3>{lane.label}</h3>
      <p className="traffic-task">{lane.task}</p>

      <dl className="traffic-lane-facts">
        <div>
          <dt>Background activity</dt>
          <dd>{lane.backgroundActivity}</dd>
        </div>
        <div>
          <dt>Blocker</dt>
          <dd>{lane.blocker}</dd>
        </div>
        <div>
          <dt>Next action</dt>
          <dd>{lane.nextAction}</dd>
        </div>
        <div>
          <dt>Terminal condition</dt>
          <dd>{lane.terminalCondition}</dd>
        </div>
      </dl>

      <div className="traffic-evidence">
        <span>Evidence</span>
        <strong>{lane.evidenceRef}</strong>
        <time dateTime={lane.evidenceAt}>{formatAge(lane.evidenceAt)}</time>
      </div>
    </article>
  );
}

function TrafficMetric({
  label,
  value,
  detail,
  tone = "neutral",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "neutral" | TrafficState;
}) {
  return (
    <div className={`traffic-metric ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function TrafficCount({ state, value }: { state: TrafficState; value: number }) {
  return (
    <span className={`traffic-count ${state}`}>
      <span aria-hidden="true" />
      {value} {state}
    </span>
  );
}

function TrafficSkeleton() {
  return (
    <>
      {modelOrder.map((model) => (
        <div className="traffic-model-group traffic-skeleton" key={model} aria-hidden="true" />
      ))}
    </>
  );
}

function countStates(lanes: TrafficLane[]): Record<TrafficState, number> {
  return lanes.reduce<Record<TrafficState, number>>(
    (counts, lane) => {
      counts[lane.state] += 1;
      return counts;
    },
    { green: 0, yellow: 0, red: 0 },
  );
}

function humanize(value: string): string {
  return value.replaceAll("_", " ").toLowerCase();
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "unknown"
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "medium",
      }).format(date);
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
