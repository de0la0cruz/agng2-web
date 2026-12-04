"use client";

import { useRef, useState } from "react";

import type { CloudControlCommandInput, CloudControlSnapshot } from "../../../lib/cloud-control";
import { buildAdvancedCommand } from "../../../lib/cloud-control-command";

type Incident = CloudControlSnapshot["resources"]["providerUncertaintyIncidents"][number];

export function ProviderUncertaintyResolution({
  incidents,
  busy,
  reason,
  onSubmit,
  onError,
}: {
  incidents: readonly Incident[];
  busy: boolean;
  reason: string;
  onSubmit: (command: CloudControlCommandInput, success: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [selectedAuthorizationId, setSelectedAuthorizationId] = useState("");
  const [basis, setBasis] = useState<"exact_provider_dashboard" | "conservative_maximum">(
    "conservative_maximum",
  );
  const [inputTokens, setInputTokens] = useState("");
  const [outputTokens, setOutputTokens] = useState("");
  const [totalTokens, setTotalTokens] = useState("");
  const [accountedMicrousd, setAccountedMicrousd] = useState("");
  const [evidenceSha256, setEvidenceSha256] = useState("");
  const [confirmedMaximum, setConfirmedMaximum] = useState(false);
  const operationId = useRef("");
  const selected = incidents.find(
    (incident) => incident.providerAuthorizationId === selectedAuthorizationId,
  );

  function invalidate(): void {
    operationId.current = "";
  }

  function choose(incident: Incident): void {
    invalidate();
    setSelectedAuthorizationId(incident.providerAuthorizationId);
    setBasis("conservative_maximum");
    setInputTokens("");
    setOutputTokens("");
    setTotalTokens("");
    setAccountedMicrousd("");
    setEvidenceSha256("");
    setConfirmedMaximum(false);
    onError("");
  }

  async function submitResolution(): Promise<void> {
    if (!selected) return onError("Select one exact unresolved provider incident.");
    const ownerReason = reason.trim();
    if (ownerReason.length < 3) {
      return onError("Enter the audited owner reason above before resolving uncertainty.");
    }
    if (!/^[a-f0-9]{64}$/u.test(evidenceSha256)) {
      return onError("Enter the lowercase SHA-256 of the bounded resolution evidence.");
    }
    if (basis === "conservative_maximum" && !confirmedMaximum) {
      return onError("Confirm that the full authorized maximum will be accounted.");
    }
    try {
      operationId.current ||= crypto.randomUUID();
      const exact = basis === "exact_provider_dashboard";
      const command = buildAdvancedCommand({
        kind: "resolve_provider_uncertainty",
        targetId: selected.jobId,
        secondaryId: "",
        expectedVersion: selected.jobRowVersion,
        expectedKeyVersion: 1,
        targetStatus: "suspended",
        auditTargetKind: "job",
        reason: ownerReason,
        idempotencyKey: operationId.current,
        providerAuthorizationId: selected.providerAuthorizationId,
        resolutionBasis: basis,
        inputTokens: exact ? parseWholeNumber(inputTokens, "Input tokens") : null,
        outputTokens: exact ? parseWholeNumber(outputTokens, "Output tokens") : null,
        totalTokens: exact ? parseWholeNumber(totalTokens, "Total tokens") : null,
        accountedMicrousd: exact ? parseWholeNumber(accountedMicrousd, "Accounted microusd") : null,
        resolutionEvidenceSha256: evidenceSha256,
      });
      await onSubmit(
        command,
        basis === "conservative_maximum"
          ? "The exact incident resolution was queued with the full authorized maximum. Provider spending remains paused until signed reconciliation."
          : "The exact provider-dashboard resolution was queued. Provider spending remains paused until signed reconciliation.",
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : "The uncertainty resolution is invalid.");
    }
  }

  return (
    <section className="card card-pad" style={{ gridColumn: "1 / -1" }}>
      <p className="eyebrow">Provider execution uncertainty</p>
      <h2>
        {incidents.length} incident{incidents.length === 1 ? "" : "s"} awaiting owner resolution
      </h2>
      <p className="muted" style={{ fontSize: 13 }}>
        This owner-only projection contains bounded identities and hashes, never request bodies or
        provider responses. Select the exact job version and reconcile either from exact provider
        dashboard usage or by accounting the full authorized maximum.
      </p>
      {incidents.length === 0 ? (
        <div className="notice">No recorded provider uncertainty requires resolution.</div>
      ) : (
        <div className="data-list" style={{ marginTop: 12 }}>
          {incidents.map((incident) => (
            <div className="data-row" key={incident.providerAuthorizationId}>
              <span style={{ minWidth: 0 }}>
                <strong>{incident.uncertaintyReason.replaceAll("_", " ")}</strong>
                <small style={{ overflowWrap: "anywhere" }}>
                  job {incident.jobId} · row {incident.jobRowVersion} ·{" "}
                  {incident.resolutionState.replaceAll("_", " ")}
                  {incident.resolutionCommand
                    ? ` · ${incident.resolutionCommand.status} retry ${incident.resolutionCommand.attemptCount}/20 (continues until authoritative)`
                    : ""}
                </small>
              </span>
              <button
                className="button secondary compact"
                type="button"
                disabled={busy || Boolean(incident.resolutionCommand)}
                onClick={() => choose(incident)}
              >
                {incident.resolutionCommand ? "Reconciliation queued" : "Resolve exact incident"}
              </button>
            </div>
          ))}
        </div>
      )}

      {selected ? (
        <div className="notice warning" style={{ marginTop: 16 }}>
          <dl style={{ fontSize: 13, lineHeight: 1.7, overflowWrap: "anywhere" }}>
            <dt className="label">Exact authorization incident</dt>
            <dd style={{ margin: "0 0 8px" }}>{selected.providerAuthorizationId}</dd>
            <dt className="label">Recorded evidence / receipt SHA-256</dt>
            <dd style={{ margin: "0 0 8px" }}>
              {selected.uncertaintyEvidenceSha256} / {selected.uncertaintyReceiptSha256}
            </dd>
            <dt className="label">Authorized maximum</dt>
            <dd style={{ margin: 0 }}>
              {selected.maximumInputTokens} input + {selected.maximumOutputTokens} output ={" "}
              {selected.maximumTotalTokens} tokens; {selected.maximumMicrousd} microusd
            </dd>
          </dl>
          <div className="grid two" style={{ marginTop: 12 }}>
            <label>
              <span className="label">Resolution basis</span>
              <select
                value={basis}
                onChange={(event) => {
                  invalidate();
                  setBasis(event.target.value as typeof basis);
                  setConfirmedMaximum(false);
                }}
              >
                <option value="conservative_maximum">Account full authorized maximum</option>
                <option value="exact_provider_dashboard">Use exact provider dashboard</option>
              </select>
            </label>
            <label>
              <span className="label">Resolution evidence SHA-256</span>
              <input
                autoComplete="off"
                spellCheck={false}
                value={evidenceSha256}
                onChange={(event) => {
                  invalidate();
                  setEvidenceSha256(event.target.value.trim().toLocaleLowerCase("en-US"));
                }}
                placeholder="64 lowercase hexadecimal characters"
              />
              <small>
                {basis === "exact_provider_dashboard"
                  ? "Hash the bounded provider-dashboard receipt or export kept privately outside this repository and chat."
                  : "Hash the canonical owner reconciliation note kept privately outside this repository and chat."}
              </small>
            </label>
          </div>
          {basis === "exact_provider_dashboard" ? (
            <div className="grid four" style={{ marginTop: 12 }}>
              {[
                ["Input tokens", inputTokens, setInputTokens],
                ["Output tokens", outputTokens, setOutputTokens],
                ["Total tokens", totalTokens, setTotalTokens],
                ["Accounted microusd", accountedMicrousd, setAccountedMicrousd],
              ].map(([label, value, setter]) => (
                <label key={String(label)}>
                  <span className="label">{String(label)}</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={String(value)}
                    onChange={(event) => {
                      invalidate();
                      (setter as (next: string) => void)(event.target.value);
                    }}
                  />
                </label>
              ))}
            </div>
          ) : (
            <label style={{ display: "block", marginTop: 12 }}>
              <input
                type="checkbox"
                checked={confirmedMaximum}
                onChange={(event) => {
                  invalidate();
                  setConfirmedMaximum(event.target.checked);
                }}
              />{" "}
              I confirm accounting the full authorized maximum of {selected.maximumMicrousd}{" "}
              microusd without claiming observed usage.
            </label>
          )}
          <button
            className="button"
            type="button"
            style={{ marginTop: 14 }}
            disabled={busy}
            onClick={() => void submitResolution()}
          >
            Queue exact uncertainty resolution
          </button>
        </div>
      ) : null}
    </section>
  );
}

function parseWholeNumber(value: string, label: string): number {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw new Error(`${label} must be a non-negative whole number.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} exceeds the safe integer range.`);
  return parsed;
}
