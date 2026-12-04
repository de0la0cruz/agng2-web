"use client";

import { useEffect, useState } from "react";

import { api } from "../../../lib/client-api";
import type { MockRun } from "../../../lib/mock-store";
import { isCancellableRun, isRetryableRun } from "../../../lib/run-actions";

export default function RunsPage() {
  const [runs, setRuns] = useState<MockRun[]>([]);
  const [error, setError] = useState("");
  const [pendingRunIds, setPendingRunIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const load = (): void => {
      void api<{ runs: MockRun[] }>("/api/runs")
        .then((response) => setRuns(response.runs))
        .catch((caught: unknown) => {
          setError(caught instanceof Error ? caught.message : "Could not load runs.");
        });
    };
    load();
    const timer = window.setInterval(load, 2_000);
    return () => window.clearInterval(timer);
  }, []);

  async function cancel(id: string): Promise<void> {
    setError("");
    setPendingRunIds((current) => new Set(current).add(id));
    try {
      const state = await api<{ runs: MockRun[] }>(`/api/runs/${id}/cancel`, { method: "POST" });
      setRuns(state.runs);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Cancellation failed.");
    } finally {
      setPendingRunIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  async function retry(id: string): Promise<void> {
    setError("");
    setPendingRunIds((current) => new Set(current).add(id));
    try {
      const state = await api<{ runs: MockRun[]; retriedRunId: string }>(`/api/runs/${id}/retry`, {
        method: "POST",
      });
      setRuns(state.runs);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Retry failed.");
    } finally {
      setPendingRunIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Durable execution trace</p>
          <h1>Runs</h1>
          <p>
            Synchronization, retrieval, chat, synthesis, and write activity with bounded retries,
            progress, cancellation, and visible terminal failures.
          </p>
        </div>
        <div className="pill">{runs.length} recorded runs</div>
      </div>

      {error ? (
        <div className="notice warning" role="alert" style={{ marginBottom: 18 }}>
          {error}
        </div>
      ) : null}

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Run</th>
                <th scope="col">Kind</th>
                <th scope="col">Status</th>
                <th scope="col">Sources</th>
                <th scope="col">Duration</th>
                <th scope="col">Detail</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <td>
                    <div className="file-name">{run.id.slice(0, 18)}…</div>
                    <div className="file-path">{new Date(run.startedAt).toLocaleString()}</div>
                  </td>
                  <td style={{ textTransform: "capitalize" }}>{run.kind}</td>
                  <td>
                    <span className={`state ${run.status === "awaiting_approval" ? "stale" : ""}`}>
                      {run.status.replaceAll("_", " ")}
                    </span>
                  </td>
                  <td>{run.sourceCount}</td>
                  <td>
                    {run.durationMs === undefined ? "—" : `${run.durationMs.toLocaleString()} ms`}
                  </td>
                  <td className="muted">{run.detail}</td>
                  <td>
                    {isCancellableRun(run) ? (
                      <button
                        className="button secondary"
                        type="button"
                        disabled={pendingRunIds.has(run.id)}
                        onClick={() => void cancel(run.id)}
                      >
                        {pendingRunIds.has(run.id) ? "Cancelling…" : "Cancel"}
                      </button>
                    ) : isRetryableRun(run) ? (
                      <button
                        className="button secondary"
                        type="button"
                        disabled={pendingRunIds.has(run.id)}
                        onClick={() => void retry(run.id)}
                      >
                        {pendingRunIds.has(run.id) ? "Retrying…" : "Retry"}
                      </button>
                    ) : run.kind === "cleanup" &&
                      (run.status === "queued" || run.status === "running") ? (
                      <span className="muted">Deletion in progress</span>
                    ) : (
                      <span className="muted">No action</span>
                    )}
                  </td>
                </tr>
              ))}
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="muted">
                    No runs yet. Synchronize the mock corpus to create the first durable trace.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
