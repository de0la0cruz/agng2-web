import { HandshakeOperationsDashboard } from "../../../components/handshake-operations-dashboard";

export default function HandshakeOperationsPage() {
  return (
    <div className="page handshake-ops-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Local handshake control surface</p>
          <h1>Handshake operations</h1>
          <p>
            Evidence-backed progress for Claude, Grok, and Codex worktrees. The dashboard refreshes
            from local Git, durable receipts, and the live critical-path plan without mutating any
            task.
          </p>
        </div>
        <div className="pill">
          <span className="pulse-dot" aria-hidden="true" />
          local · read only
        </div>
      </div>
      <HandshakeOperationsDashboard />
    </div>
  );
}
