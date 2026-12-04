export interface RunActionState {
  kind: string;
  status: string;
}

export function isRetryableRun(run: RunActionState): boolean {
  return (
    (run.kind === "sync" || run.kind === "synthesis" || run.kind === "cleanup") &&
    (run.status === "failed" || run.status === "cancelled")
  );
}

export function isCancellableRun(run: RunActionState): boolean {
  return (
    (run.kind === "sync" || run.kind === "synthesis") &&
    (run.status === "queued" || run.status === "running" || run.status === "awaiting_approval")
  );
}
