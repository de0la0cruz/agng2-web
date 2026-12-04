"use client";

import { useEffect, useRef, useState } from "react";

import type {
  AenOwnerControlAction,
  AenOwnerControlResponse,
  AenOwnerControlView,
} from "../../../lib/aen-owner-control";
import { api } from "../../../lib/client-api";
import type {
  CloudControlCommandInput,
  CloudControlCommandResponse,
  CloudControlSnapshot,
} from "../../../lib/cloud-control";
import type { DefinitionPublicationInput } from "../../../lib/cloud-control-definition";
import {
  ADVANCED_COMMAND_KINDS,
  buildAdvancedCommand,
  type AdvancedCommandKind,
} from "../../../lib/cloud-control-command";
import { DefinitionPublisher } from "./definition-publisher";
import { OwnerExportRetrieval } from "./owner-export-retrieval";
import { ProviderUncertaintyResolution } from "./provider-uncertainty-resolution";

const commandIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export default function CloudControlPage() {
  const [state, setState] = useState<CloudControlSnapshot | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [advancedKind, setAdvancedKind] = useState<AdvancedCommandKind>("reconcile_job");
  const [targetId, setTargetId] = useState("");
  const [secondaryId, setSecondaryId] = useState("");
  const [queuedExportCommandId, setQueuedExportCommandId] = useState("");
  const [expectedVersion, setExpectedVersion] = useState(0);
  const [expectedKeyVersion, setExpectedKeyVersion] = useState(1);
  const [targetStatus, setTargetStatus] = useState<"active" | "suspended">("suspended");
  const [auditTargetKind, setAuditTargetKind] = useState<
    "member" | "upload" | "job" | "artifact" | "device" | "deletion"
  >("job");
  const [activationPortalUrl, setActivationPortalUrl] = useState("");
  const [activationDeployId, setActivationDeployId] = useState("");
  const [activationSupabaseRef, setActivationSupabaseRef] = useState("");
  const [activationMigrationTag, setActivationMigrationTag] = useState("");
  const [activationG3Sha256, setActivationG3Sha256] = useState("");
  const [activationG4Sha256, setActivationG4Sha256] = useState("");
  const [activationG5Sha256, setActivationG5Sha256] = useState("");
  const [aenControl, setAenControl] = useState<AenOwnerControlView | null>(null);
  const [aenBusy, setAenBusy] = useState(false);
  const [aenError, setAenError] = useState("");
  const activationOperationId = useRef("");

  useEffect(() => {
    api<CloudControlSnapshot>("/api/cloud-control")
      .then((snapshot) => {
        setState(snapshot);
        setActivationPortalUrl(snapshot.deployment.siteUrl ?? "");
        setActivationDeployId(snapshot.deployment.deployId ?? "");
        setActivationSupabaseRef(snapshot.deployment.supabaseProjectRef ?? "");
        setActivationMigrationTag(snapshot.deployment.cloudMigrationTag ?? "");
      })
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : "Cloud Control could not be loaded.");
      });
  }, []);

  useEffect(() => {
    let active = true;
    void api<AenOwnerControlResponse>("/api/cloud-control/aen")
      .then((response) => {
        if (active) setAenControl(response.control);
      })
      .catch((caught: unknown) => {
        if (active) {
          setAenError(
            caught instanceof Error ? caught.message : "Local AEN status is unavailable.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  async function submit(command: CloudControlCommandInput, success: string): Promise<void> {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await api<CloudControlCommandResponse>("/api/cloud-control", {
        method: "POST",
        body: JSON.stringify(command),
      });
      if (
        response.receipt.commandKind !== command.commandKind ||
        !commandIdPattern.test(response.receipt.commandId)
      ) {
        throw new Error("The queued command receipt failed exact binding validation.");
      }
      setState(response.snapshot);
      if (command.commandKind === "export_member_data") {
        setQueuedExportCommandId(response.receipt.commandId);
        setMessage(
          `${success} Exact export command UUID: ${response.receipt.commandId}. It is now in the retrieval form below.`,
        );
      } else {
        setMessage(success);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The control action failed.");
    } finally {
      setBusy(false);
    }
  }

  async function refresh(): Promise<void> {
    setBusy(true);
    setError("");
    try {
      setState(await api<CloudControlSnapshot>("/api/cloud-control"));
      setMessage("The bounded local queue snapshot was refreshed.");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "The queue snapshot could not be refreshed.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function refreshAenControl(): Promise<void> {
    setAenBusy(true);
    setAenError("");
    try {
      const response = await api<AenOwnerControlResponse>("/api/cloud-control/aen");
      setAenControl(response.control);
    } catch (caught) {
      setAenError(caught instanceof Error ? caught.message : "Local AEN status is unavailable.");
    } finally {
      setAenBusy(false);
    }
  }

  async function commandAenControl(action: AenOwnerControlAction): Promise<void> {
    setAenBusy(true);
    setAenError("");
    try {
      const response = await api<AenOwnerControlResponse>("/api/cloud-control/aen", {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      setAenControl(response.control);
    } catch (caught) {
      setAenError(
        caught instanceof Error ? caught.message : "The local AEN command failed closed.",
      );
    } finally {
      setAenBusy(false);
    }
  }

  async function submitDefinition(
    publication: DefinitionPublicationInput,
    success: string,
  ): Promise<void> {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setState(
        await api<CloudControlSnapshot>("/api/cloud-control/definition", {
          method: "POST",
          body: JSON.stringify(publication),
        }),
      );
      setMessage(success);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The definition could not be queued.");
    } finally {
      setBusy(false);
    }
  }

  async function checkQueueNow(): Promise<void> {
    const value = requiredReason();
    if (!value || !state) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await api<{
        snapshot?: CloudControlSnapshot;
        wakeDelivery: "signaled" | "not_running";
      }>("/api/cloud-control/check-queue", {
        method: "POST",
        body: JSON.stringify({
          actionVersion: "agng-local-check-queue-v1",
          idempotencyKey: crypto.randomUUID(),
          expectedSettingsVersion: state.extension.rowVersion,
          reason: value,
        }),
      });
      if (response.snapshot) setState(response.snapshot);
      setMessage(
        response.wakeDelivery === "signaled"
          ? "The audited request woke the outbound bridge for an immediate mailbox cycle."
          : "The audited request is recorded; the bridge will check immediately when it next starts.",
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "The queue check could not be requested.",
      );
    } finally {
      setBusy(false);
    }
  }

  function requiredReason(): string | null {
    const value = reason.trim();
    if (value.length < 3) {
      setError("Enter an owner reason of at least three characters before issuing a command.");
      return null;
    }
    return value;
  }

  function selectResource(kind: AdvancedCommandKind, id: string, version: number): void {
    setAdvancedKind(kind);
    setTargetId(id);
    setExpectedVersion(version);
    setMessage(`Selected ${id}. Review the command, target version, and audited reason below.`);
    setError("");
  }

  function changeActivationField(setter: (value: string) => void, value: string): void {
    activationOperationId.current = "";
    setter(value);
  }

  async function activateCloudBridge(): Promise<void> {
    const value = requiredReason();
    if (!value || !state?.device.deviceId || state.device.rowVersion === undefined) return;
    activationOperationId.current ||= crypto.randomUUID();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await api<{ snapshot: CloudControlSnapshot }>(
        "/api/cloud-control/activate",
        {
          method: "POST",
          body: JSON.stringify({
            activationVersion: "agng-local-cloud-activation-v1",
            idempotencyKey: activationOperationId.current,
            reason: value,
            expectedSettingsVersion: state.extension.rowVersion,
            deviceId: state.device.deviceId,
            expectedDeviceVersion: state.device.rowVersion,
            portalUrl: activationPortalUrl.trim(),
            deployId: activationDeployId.trim(),
            supabaseProjectRef: activationSupabaseRef.trim(),
            cloudMigrationTag: activationMigrationTag.trim(),
            g3EvidenceSha256: activationG3Sha256.trim(),
            g4EvidenceSha256: activationG4Sha256.trim(),
            g5EvidenceSha256: activationG5Sha256.trim(),
          }),
        },
      );
      setState(response.snapshot);
      setMessage(
        "The paired outbound bridge is activated. Intake, maintenance mode, and provider spending remain paused until separately resumed.",
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Cloud activation failed closed.");
    } finally {
      setBusy(false);
    }
  }

  const configured = Boolean(state?.deployment.siteUrl && state.deployment.supabaseProjectRef);
  const activationHashesValid = [activationG3Sha256, activationG4Sha256, activationG5Sha256].every(
    (value) => /^[a-f0-9]{64}$/u.test(value.trim()),
  );
  const activationReady = Boolean(
    state &&
    !state.testOnlyAdapter &&
    state.device.deviceId &&
    state.device.rowVersion !== undefined &&
    activationPortalUrl.trim() &&
    activationDeployId.trim() &&
    activationSupabaseRef.trim() &&
    activationMigrationTag.trim() &&
    activationHashesValid,
  );
  const memberTotal = sum(state?.activity.members);
  const jobTotal = sum(state?.activity.jobs);

  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Owner-only hybrid operations</p>
          <h1>Cloud Control</h1>
          <p>
            Govern the reduced member portal and outbound relay without exposing this owner station
            or moving its corpus, Dropbox, OpenAI, PostgreSQL, or Redis authority into the cloud.
          </p>
        </div>
        <div className="pill">
          {state?.extension.enabled ? "Extension enabled" : "Provider-free · disabled"}
        </div>
      </div>

      {state?.testOnlyAdapter ? (
        <div className="notice warning" style={{ marginBottom: 18 }}>
          TEST-ONLY ADAPTER — no Netlify, Supabase, member, Storage, bridge, or provider operation
          is occurring.
        </div>
      ) : null}
      {message ? (
        <div className="notice" aria-live="polite" style={{ marginBottom: 18 }}>
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="notice warning" role="alert" style={{ marginBottom: 18 }}>
          {error}
        </div>
      ) : null}

      <section className="card card-pad" style={{ marginBottom: 18 }}>
        <div className="page-heading" style={{ marginBottom: 14 }}>
          <div>
            <p className="eyebrow">Owner-only sovereign runtime</p>
            <h2>Local AEN devnet</h2>
            <p>
              Single-operator local development network · no external value intended. These controls
              never expose a node, key, path, receipt, or operator endpoint to the browser.
            </p>
          </div>
          <div className="pill">{aenControl?.lifecycle ?? "checking"}</div>
        </div>
        <div className={aenControl?.availability === "available" ? "notice" : "notice warning"}>
          {aenControl?.summary ?? "Checking the local owner operator."}
        </div>
        {aenError ? (
          <div className="notice warning" role="alert" style={{ marginTop: 12 }}>
            {aenError}
          </div>
        ) : null}
        <div className="toolbar" style={{ justifyContent: "flex-start", marginTop: 14 }}>
          <button
            className="button secondary"
            type="button"
            disabled={aenBusy}
            onClick={() => void refreshAenControl()}
          >
            Refresh AEN status
          </button>
          <button
            className="button"
            type="button"
            disabled={aenBusy || aenControl?.canStart !== true}
            onClick={() => void commandAenControl("start")}
          >
            Start local devnet
          </button>
          <button
            className="button secondary"
            type="button"
            disabled={aenBusy || aenControl?.canStop !== true}
            onClick={() => void commandAenControl("stop")}
          >
            Stop local devnet
          </button>
        </div>
      </section>

      <div className="grid two">
        <section className="card card-pad">
          <p className="eyebrow">Station and bridge</p>
          <h2>{stationLabel(state)}</h2>
          <dl style={{ fontSize: 13, lineHeight: 1.8 }}>
            <dt className="label">Cloud intake</dt>
            <dd style={{ margin: "0 0 10px" }}>
              {state?.extension.intakePaused !== false ? "Paused (fail-closed)" : "Active"}
            </dd>
            <dt className="label">Outbound bridge</dt>
            <dd style={{ margin: "0 0 10px" }}>
              {state?.extension.bridgeEnabled
                ? state.extension.bridgeStatus.replaceAll("_", " ")
                : "Disabled"}
            </dd>
            <dt className="label">Protocol</dt>
            <dd style={{ margin: 0 }}>{state?.extension.protocolVersion ?? "1.0.0"}</dd>
          </dl>
          <label className="label" htmlFor="cloud-control-reason">
            Owner reason (required and audited)
          </label>
          <input
            id="cloud-control-reason"
            value={reason}
            maxLength={1_000}
            onChange={(event) => setReason(event.target.value)}
            placeholder="State why this control action is necessary"
          />
          <div className="toolbar" style={{ justifyContent: "flex-start", marginTop: 14 }}>
            <button
              className="button secondary"
              type="button"
              disabled={busy || !state?.extension.bridgeEnabled}
              onClick={() => void checkQueueNow()}
            >
              Check queue now
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={busy}
              onClick={() => void refresh()}
            >
              Refresh snapshot
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={busy || state?.extension.intakePaused !== false}
              onClick={() => {
                const value = requiredReason();
                if (value)
                  void submit(
                    {
                      commandKind: "set_global_intake",
                      intakeState: "paused",
                      expectedVersion: state?.extension.authoritativeControlRowVersion ?? 0,
                      reason: value,
                      idempotencyKey: crypto.randomUUID(),
                    },
                    "New cloud claims are paused. Local owner workflows remain available.",
                  );
              }}
            >
              Stop claiming new cloud work
            </button>
            <button
              className="button"
              type="button"
              disabled={busy || !state?.extension.bridgeEnabled || !state.extension.intakePaused}
              onClick={() => {
                const value = requiredReason();
                if (value)
                  void submit(
                    {
                      commandKind: "set_global_intake",
                      intakeState: "active",
                      expectedVersion: state?.extension.authoritativeControlRowVersion ?? 0,
                      reason: value,
                      idempotencyKey: crypto.randomUUID(),
                    },
                    "Cloud claims may resume when the paired outbound bridge is online.",
                  );
              }}
            >
              Resume claims
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={busy || state?.extension.providerSpendPaused === true}
              onClick={() => {
                const value = requiredReason();
                if (value)
                  void submit(
                    {
                      commandKind: "pause_provider_spend",
                      expectedVersion: state?.extension.authoritativeControlRowVersion ?? 0,
                      reason: value,
                      idempotencyKey: crypto.randomUUID(),
                    },
                    "New provider spending is paused locally and queued for cloud reconciliation.",
                  );
              }}
            >
              Pause provider spending
            </button>
            <button
              className="button"
              type="button"
              disabled={
                busy || !state?.extension.bridgeEnabled || !state.extension.providerSpendPaused
              }
              onClick={() => {
                const value = requiredReason();
                if (value)
                  void submit(
                    {
                      commandKind: "resume_provider_spend",
                      expectedVersion: state?.extension.authoritativeControlRowVersion ?? 0,
                      reason: value,
                      idempotencyKey: crypto.randomUUID(),
                    },
                    "Provider spending resume was queued. The signed control snapshot remains the sole relaxation authority.",
                  );
              }}
            >
              Resume provider spending
            </button>
          </div>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">Cloud deployment</p>
          <h2>{configured ? "Configured" : "Not provisioned"}</h2>
          <dl style={{ fontSize: 13, lineHeight: 1.8 }}>
            <dt className="label">Portal</dt>
            <dd style={{ margin: "0 0 10px", overflowWrap: "anywhere" }}>
              {state?.deployment.siteUrl ?? "No Netlify site linked"}
            </dd>
            <dt className="label">Identity registration</dt>
            <dd style={{ margin: "0 0 10px" }}>
              {state?.deployment.identityRegistrationMode === "open" ? "Open" : "Invite-only"}
            </dd>
            <dt className="label">Cloud migration</dt>
            <dd style={{ margin: 0 }}>
              {state?.deployment.cloudMigrationTag ?? "No Supabase migration applied"}
            </dd>
          </dl>
          <div className="notice" style={{ marginTop: 14 }}>
            External provisioning remains a separate owner checkpoint. No account credential is
            stored or displayed here.
          </div>
          {!state?.extension.enabled ? (
            <div style={{ marginTop: 18 }}>
              <p className="eyebrow">Fail-closed activation receipt</p>
              <p className="muted" style={{ fontSize: 13 }}>
                Enter only the public deployment identities and SHA-256 evidence produced by green
                G3, G4, and G5 checks. Activation requires the exact paired device and current row
                versions; it does not resume intake or provider spending.
              </p>
              <label className="label" htmlFor="activation-portal-url">
                Exact HTTPS portal origin
              </label>
              <input
                id="activation-portal-url"
                inputMode="url"
                value={activationPortalUrl}
                onChange={(event) =>
                  changeActivationField(setActivationPortalUrl, event.target.value)
                }
                placeholder="https://site-name.netlify.app/"
              />
              <div className="grid two" style={{ marginTop: 12 }}>
                <div>
                  <label className="label" htmlFor="activation-deploy-id">
                    Netlify deploy ID
                  </label>
                  <input
                    id="activation-deploy-id"
                    value={activationDeployId}
                    onChange={(event) =>
                      changeActivationField(setActivationDeployId, event.target.value)
                    }
                  />
                </div>
                <div>
                  <label className="label" htmlFor="activation-supabase-ref">
                    Supabase project ref
                  </label>
                  <input
                    id="activation-supabase-ref"
                    value={activationSupabaseRef}
                    onChange={(event) =>
                      changeActivationField(setActivationSupabaseRef, event.target.value)
                    }
                  />
                </div>
              </div>
              <label className="label" htmlFor="activation-migration-tag" style={{ marginTop: 12 }}>
                Verified cloud migration tag
              </label>
              <input
                id="activation-migration-tag"
                value={activationMigrationTag}
                onChange={(event) =>
                  changeActivationField(setActivationMigrationTag, event.target.value)
                }
              />
              {[
                ["G3 Supabase evidence SHA-256", activationG3Sha256, setActivationG3Sha256],
                ["G4 Netlify evidence SHA-256", activationG4Sha256, setActivationG4Sha256],
                ["G5 pairing evidence SHA-256", activationG5Sha256, setActivationG5Sha256],
              ].map(([label, value, setter], index) => (
                <div key={String(label)} style={{ marginTop: 12 }}>
                  <label className="label" htmlFor={`activation-gate-${index + 3}`}>
                    {String(label)}
                  </label>
                  <input
                    id={`activation-gate-${index + 3}`}
                    autoComplete="off"
                    spellCheck={false}
                    value={String(value)}
                    onChange={(event) =>
                      changeActivationField(
                        setter as (next: string) => void,
                        event.target.value.toLocaleLowerCase("en-US"),
                      )
                    }
                    placeholder="64 lowercase hexadecimal characters"
                  />
                </div>
              ))}
              <button
                className="button"
                type="button"
                style={{ marginTop: 14 }}
                disabled={busy || !activationReady}
                onClick={() => void activateCloudBridge()}
              >
                Activate paired bridge (keep processing paused)
              </button>
            </div>
          ) : null}
        </section>

        <section className="card card-pad">
          <p className="eyebrow">Mailbox and members</p>
          <h2>
            {memberTotal} member{memberTotal === 1 ? "" : "s"} · {jobTotal} job
            {jobTotal === 1 ? "" : "s"}
          </h2>
          <dl style={{ fontSize: 13, lineHeight: 1.8 }}>
            <dt className="label">Member states</dt>
            <dd style={{ margin: "0 0 10px" }}>{formatCounts(state?.activity.members)}</dd>
            <dt className="label">Job states</dt>
            <dd style={{ margin: "0 0 10px" }}>{formatCounts(state?.activity.jobs)}</dd>
            <dt className="label">Pending deliveries / deletions / commands</dt>
            <dd style={{ margin: 0 }}>
              {state?.activity.pendingDeliveries ?? 0} / {state?.activity.pendingDeletions ?? 0} /{" "}
              {state?.activity.pendingCommands ?? 0}
            </dd>
          </dl>
        </section>

        <section className="card card-pad">
          <p className="eyebrow">Publication and provider boundary</p>
          <h2>Zero allowance by default</h2>
          <dl style={{ fontSize: 13, lineHeight: 1.8 }}>
            <dt className="label">Active public profiles</dt>
            <dd style={{ margin: "0 0 10px" }}>{state?.activity.activeProfiles ?? 0}</dd>
            <dt className="label">Active source releases</dt>
            <dd style={{ margin: "0 0 10px" }}>{state?.activity.activeSourceReleases ?? 0}</dd>
            <dt className="label">Allocated provider budget</dt>
            <dd style={{ margin: 0 }}>{formatMicrousd(state?.providerAllowanceMicrousd ?? 0)}</dd>
          </dl>
          <div className="notice warning" style={{ marginTop: 14 }}>
            Corpus-18 is not public. Publishing any source/revision and assigning any OpenAI
            allowance require later explicit owner approvals.
          </div>
        </section>

        <DefinitionPublisher
          busy={busy}
          reason={reason}
          onSubmit={(publication, success) => void submitDefinition(publication, success)}
          onError={setError}
        />

        <ProviderUncertaintyResolution
          incidents={state?.resources.providerUncertaintyIncidents ?? []}
          busy={busy}
          reason={reason}
          onSubmit={submit}
          onError={(nextError) => {
            setError(nextError);
            if (nextError) setMessage("");
          }}
        />

        <section className="card card-pad" style={{ gridColumn: "1 / -1" }}>
          <p className="eyebrow">Mirrored control-plane resources</p>
          <h2>Select an exact versioned target</h2>
          <p className="muted" style={{ fontSize: 13 }}>
            Only pseudonymous cloud identifiers and safe states are mirrored here. Selecting a row
            pre-fills the typed command below; it does not execute anything.
          </p>
          <div className="grid two" style={{ marginTop: 14 }}>
            <ResourcePicker
              title="Members"
              items={(state?.resources.members ?? []).map((item) => ({
                id: item.memberId,
                label: item.quotaProfileVersion
                  ? `quota ${item.quotaProfileVersion}`
                  : "no quota assigned",
                status: item.status,
                version: item.rowVersion,
                kind: "set_member_status" as const,
              }))}
              onSelect={selectResource}
            />
            <ResourcePicker
              title="Jobs"
              items={(state?.resources.jobs ?? []).map((item) => ({
                id: item.jobId,
                label: item.requestKind,
                status: item.status,
                version: item.rowVersion,
                kind: "cancel_job" as const,
              }))}
              onSelect={selectResource}
            />
            <ResourcePicker
              title="Uploads"
              items={(state?.resources.uploads ?? []).map((item) => ({
                id: item.uploadId,
                label: "private ingress",
                status: item.status,
                version: item.rowVersion,
                kind: "quarantine_upload" as const,
              }))}
              onSelect={selectResource}
            />
            <ResourcePicker
              title="Processing profiles"
              items={(state?.resources.profiles ?? []).map((item) => ({
                id: item.profileId,
                label: `${item.name} · v${item.version}`,
                status: item.status,
                version: item.rowVersion,
                kind: "publish_profile" as const,
              }))}
              onSelect={selectResource}
            />
            <ResourcePicker
              title="Source releases"
              items={(state?.resources.sourceReleases ?? []).map((item) => ({
                id: item.sourceReleaseId,
                label: `release v${item.version}`,
                status: item.status,
                version: item.rowVersion,
                kind: "publish_source_release" as const,
              }))}
              onSelect={selectResource}
            />
            <ResourcePicker
              title="Deliveries and deletions"
              items={[
                ...(state?.resources.deliveries ?? []).map((item) => ({
                  id: item.deliveryId,
                  label: "delivery",
                  status: item.status,
                  version: item.rowVersion,
                  kind: "reconcile_delivery" as const,
                })),
                ...(state?.resources.deletions ?? []).map((item) => ({
                  id: item.deletionId,
                  label: "deletion",
                  status: item.status,
                  version: item.rowVersion,
                  kind: "retry_deletion" as const,
                })),
              ]}
              onSelect={selectResource}
            />
          </div>
        </section>

        <OwnerExportRetrieval
          key={queuedExportCommandId || "owner-export-retrieval"}
          queuedCommandId={queuedExportCommandId}
        />

        <section className="card card-pad" style={{ gridColumn: "1 / -1" }}>
          <p className="eyebrow">Versioned owner command</p>
          <h2>Queue a typed reconciliation action</h2>
          <p className="muted" style={{ fontSize: 13 }}>
            The server validates this action against the exact command contract, current local row
            version where mirrored, a one-use idempotency key, and the owner reason above.
          </p>
          <div className="grid four" style={{ marginTop: 14 }}>
            <label>
              <span className="label">Command</span>
              <select
                value={advancedKind}
                onChange={(event) => setAdvancedKind(event.target.value as AdvancedCommandKind)}
              >
                {ADVANCED_COMMAND_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="label">Target UUID</span>
              <input
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
                placeholder="Member, job, device, upload, or release UUID"
              />
            </label>
            <label>
              <span className="label">Expected row version</span>
              <input
                type="number"
                min={0}
                value={expectedVersion}
                onChange={(event) => setExpectedVersion(Number(event.target.value))}
              />
            </label>
            <label>
              <span className="label">Secondary UUID</span>
              <input
                value={secondaryId}
                onChange={(event) => setSecondaryId(event.target.value)}
                placeholder="Quota profile UUID when required"
              />
            </label>
            <label>
              <span className="label">Expected key version</span>
              <input
                type="number"
                min={1}
                value={expectedKeyVersion}
                onChange={(event) => setExpectedKeyVersion(Number(event.target.value))}
              />
            </label>
            <label>
              <span className="label">Member target status</span>
              <select
                value={targetStatus}
                onChange={(event) => setTargetStatus(event.target.value as typeof targetStatus)}
              >
                <option value="active">active</option>
                <option value="suspended">suspended</option>
              </select>
            </label>
            <label>
              <span className="label">Audit target kind</span>
              <select
                value={auditTargetKind}
                onChange={(event) =>
                  setAuditTargetKind(event.target.value as typeof auditTargetKind)
                }
              >
                {(["member", "upload", "job", "artifact", "device", "deletion"] as const).map(
                  (kind) => (
                    <option key={kind} value={kind}>
                      {kind}
                    </option>
                  ),
                )}
              </select>
            </label>
          </div>
          <div className="toolbar" style={{ justifyContent: "flex-start", marginTop: 14 }}>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => {
                const value = requiredReason();
                if (!value) return;
                try {
                  const command = buildAdvancedCommand({
                    kind: advancedKind,
                    targetId,
                    secondaryId,
                    expectedVersion,
                    expectedKeyVersion,
                    targetStatus,
                    auditTargetKind,
                    reason: value,
                  });
                  void submit(
                    command,
                    `${advancedKind.replaceAll("_", " ")} was queued for signed reconciliation.`,
                  );
                } catch (caught) {
                  setError(
                    caught instanceof Error ? caught.message : "The typed command is incomplete.",
                  );
                }
              }}
            >
              Queue signed command
            </button>
          </div>
        </section>

        <section className="card card-pad" style={{ gridColumn: "1 / -1" }}>
          <p className="eyebrow">Free-tier safety watermarks</p>
          <h2>Global intake stops at 90%</h2>
          <div className="grid four" style={{ marginTop: 14 }}>
            <Metric label="Netlify credits" value={state?.watermarks.netlifyCredits ?? 0} />
            <Metric label="Database" value={state?.watermarks.database ?? 0} />
            <Metric label="Storage" value={state?.watermarks.storage ?? 0} />
            <Metric label="Egress" value={state?.watermarks.egress ?? 0} />
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 14 }}>
            At 90%, new uploads and jobs stop while authentication, existing results,
            export/deletion, and local owner controls remain available where the platform permits.
          </p>
        </section>
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="notice">
      <strong>{value}%</strong>
      <br />
      <span className="muted">{label}</span>
    </div>
  );
}

function ResourcePicker({
  title,
  items,
  onSelect,
}: {
  title: string;
  items: ReadonlyArray<{
    id: string;
    label: string;
    status: string;
    version: number;
    kind: AdvancedCommandKind;
  }>;
  onSelect: (kind: AdvancedCommandKind, id: string, version: number) => void;
}) {
  return (
    <div className="notice">
      <strong>{title}</strong>
      {items.length === 0 ? (
        <p className="muted" style={{ marginBottom: 0 }}>
          No mirrored records.
        </p>
      ) : (
        <div className="data-list" style={{ marginTop: 10 }}>
          {items.slice(0, 10).map((item) => (
            <div className="data-row" key={`${item.kind}:${item.id}`}>
              <span style={{ minWidth: 0 }}>
                <strong>{item.status.replaceAll("_", " ")}</strong>
                <small style={{ overflowWrap: "anywhere" }}>
                  {item.label} · {item.id} · row {item.version}
                </small>
              </span>
              <button
                className="button secondary compact"
                type="button"
                onClick={() => onSelect(item.kind, item.id, item.version)}
              >
                Use
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function stationLabel(state: CloudControlSnapshot | null): string {
  if (!state?.extension.bridgeEnabled) return "Owner station local · cloud relay off";
  if (state.extension.stationStatus === "online") return "Owner station online";
  if (state.extension.stationStatus === "incompatible_protocol") return "Incompatible protocol";
  if (state.extension.stationStatus === "paused") return "Owner station paused";
  if (state.extension.stationStatus === "degraded") return "Owner station degraded";
  return "Owner station offline · processing will resume when available";
}

function sum(values: Record<string, number> | undefined): number {
  return Object.values(values ?? {}).reduce((total, value) => total + value, 0);
}

function formatCounts(values: Record<string, number> | undefined): string {
  const entries = Object.entries(values ?? {});
  return entries.length
    ? entries.map(([key, value]) => `${key.replaceAll("_", " ")}: ${value}`).join(" · ")
    : "None";
}

function formatMicrousd(value: number): string {
  return `$${(value / 1_000_000).toFixed(2)}`;
}
