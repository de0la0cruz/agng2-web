"use client";

import { useEffect, useRef, useState } from "react";

import {
  retrieveOwnerExportByCommand,
  type RetrievedOwnerExport,
} from "../../../lib/cloud-owner-export-client";

type ReadyExport = RetrievedOwnerExport & { downloadUrl: string };

export function OwnerExportRetrieval({ queuedCommandId = "" }: { queuedCommandId?: string }) {
  const [commandId, setCommandId] = useState(queuedCommandId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [ready, setReady] = useState<ReadyExport | null>(null);
  const downloadUrl = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (downloadUrl.current) URL.revokeObjectURL(downloadUrl.current);
    },
    [],
  );

  async function copyQueuedCommandId(): Promise<void> {
    try {
      await navigator.clipboard.writeText(queuedCommandId);
      setCopyStatus("Copied.");
    } catch {
      setCopyStatus("Select the prefilled UUID to copy it.");
    }
  }

  async function retrieve(): Promise<void> {
    setBusy(true);
    setError("");
    setReady(null);
    if (downloadUrl.current) {
      URL.revokeObjectURL(downloadUrl.current);
      downloadUrl.current = null;
    }
    try {
      const result = await retrieveOwnerExportByCommand(commandId);
      const url = URL.createObjectURL(
        new Blob([result.canonicalDocument], { type: "application/json;charset=utf-8" }),
      );
      downloadUrl.current = url;
      setReady({ ...result, downloadUrl: url });
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "The owner export could not be retrieved.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card card-pad" style={{ gridColumn: "1 / -1" }}>
      <p className="eyebrow">Receipt-bound local export</p>
      <h2>Retrieve one finalized export by command</h2>
      <p className="muted" style={{ fontSize: 13 }}>
        Enter the exact signed export command UUID. This read does not list exports, query the
        cloud, expose audit history, or grant Storage access. The local file is reopened and its
        receipt, permissions, byte count, checksum, and canonical document are verified before it is
        offered.
      </p>
      {queuedCommandId ? (
        <div className="notice" aria-live="polite" style={{ marginTop: 14 }}>
          <strong>Queued export command UUID</strong>
          <p style={{ fontFamily: "var(--font-mono, monospace)", overflowWrap: "anywhere" }}>
            {queuedCommandId}
          </p>
          <button
            className="button secondary"
            type="button"
            onClick={() => void copyQueuedCommandId()}
          >
            Copy command UUID
          </button>{" "}
          {copyStatus ? <span className="muted">{copyStatus}</span> : null}
        </div>
      ) : null}
      <div className="toolbar" style={{ justifyContent: "flex-start", marginTop: 14 }}>
        <label style={{ flex: "1 1 420px" }}>
          <span className="label">Exact export command UUID</span>
          <input
            aria-label="Exact export command UUID"
            autoComplete="off"
            inputMode="text"
            spellCheck={false}
            value={commandId}
            onChange={(event) => setCommandId(event.target.value)}
            placeholder="123e4567-e89b-42d3-a456-426614174000"
          />
        </label>
        <button
          className="button secondary"
          type="button"
          disabled={busy}
          onClick={() => void retrieve()}
        >
          {busy ? "Verifying…" : "Retrieve finalized export"}
        </button>
      </div>
      {error ? (
        <div className="notice warning" role="alert" style={{ marginTop: 14 }}>
          {error}
        </div>
      ) : null}
      {ready ? (
        <div className="notice" aria-live="polite" style={{ marginTop: 14 }}>
          <strong>Exact local export verified</strong>
          <p className="muted" style={{ fontSize: 12, margin: "6px 0 12px" }}>
            Export {ready.exportId} · member {ready.internalMemberId} ·{" "}
            {ready.documentBytes.toLocaleString()} bytes · {ready.recordCount.toLocaleString()}{" "}
            records · SHA {ready.documentSha256.slice(0, 12)}… · retained until{" "}
            {ready.retentionExpiresAt}
          </p>
          <a
            className="button secondary"
            href={ready.downloadUrl}
            download={`agng-member-export-${ready.exportId}.json`}
          >
            Save verified canonical JSON
          </a>
        </div>
      ) : null}
    </section>
  );
}
