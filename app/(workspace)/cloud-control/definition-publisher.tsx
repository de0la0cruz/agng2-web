"use client";

import { useState } from "react";

import type {
  DefinitionPublicationInput,
  ProcessingProfileDefinitionFields,
} from "../../../lib/cloud-control-definition";

type DefinitionKind = "quota" | "profile" | "source";
type RequestKind = ProcessingProfileDefinitionFields["allowedRequestKinds"][number];

const REQUEST_KINDS: readonly RequestKind[] = [
  "chat",
  "monograph",
  "dictionary_entry",
  "summary",
  "synthesis",
  "mental_map",
  "conceptual_framework",
  "schema",
  "outline",
  "flowchart",
];

export function DefinitionPublisher({
  busy,
  reason,
  onSubmit,
  onError,
}: {
  busy: boolean;
  reason: string;
  onSubmit: (publication: DefinitionPublicationInput, success: string) => void;
  onError: (message: string) => void;
}) {
  const [kind, setKind] = useState<DefinitionKind>("quota");
  const [expectedVersion, setExpectedVersion] = useState(0);
  const [resourceId, setResourceId] = useState("");
  const [familyId, setFamilyId] = useState("");
  const [version, setVersion] = useState(1);

  const [quotaCode, setQuotaCode] = useState("private_pilot");
  const [quotaTargetState, setQuotaTargetState] = useState<"draft" | "active">("draft");
  const [maxFileBytes, setMaxFileBytes] = useState(1_000_000);
  const [maxFilesPerJob, setMaxFilesPerJob] = useState(2);
  const [maxPendingIngressBytes, setMaxPendingIngressBytes] = useState(2_000_000);
  const [maxRetainedSources, setMaxRetainedSources] = useState(4);
  const [maxActiveJobs, setMaxActiveJobs] = useState(1);
  const [maxQueuedOrRunningJobs, setMaxQueuedOrRunningJobs] = useState(2);
  const [maxProviderJobsPerDay, setMaxProviderJobsPerDay] = useState(0);
  const [maxResultBytes, setMaxResultBytes] = useState(200_000);
  const [providerTokenLimit, setProviderTokenLimit] = useState(0);
  const [providerBudgetMicrousd, setProviderBudgetMicrousd] = useState(0);

  const [profileTargetState, setProfileTargetState] = useState<"draft" | "published">("draft");
  const [displayName, setDisplayName] = useState("Member uploads, provider disabled");
  const [sourceMode, setSourceMode] =
    useState<ProcessingProfileDefinitionFields["allowedSourceModes"][number]>("member_uploads");
  const [requestKinds, setRequestKinds] = useState<readonly RequestKind[]>(["chat", "summary"]);
  const [retrievalLimit, setRetrievalLimit] = useState(8);
  const [outputCharacterLimit, setOutputCharacterLimit] = useState(8_000);
  const [citationExcerptLimit, setCitationExcerptLimit] = useState(400);
  const [ontologyChecksum, setOntologyChecksum] = useState("");
  const [terminologyChecksum, setTerminologyChecksum] = useState("");
  const [readingProtocolChecksum, setReadingProtocolChecksum] = useState("");
  const [systemPromptChecksum, setSystemPromptChecksum] = useState("");
  const [providerEnabled, setProviderEnabled] = useState(false);
  const [modelPolicyId, setModelPolicyId] = useState("provider-disabled");
  const [model, setModel] = useState("disabled");
  const [inputPrice, setInputPrice] = useState(0);
  const [outputPrice, setOutputPrice] = useState(0);
  const [maxInputTokens, setMaxInputTokens] = useState(1);
  const [maxOutputTokens, setMaxOutputTokens] = useState(1);

  const [processingProfileId, setProcessingProfileId] = useState("");
  const [sourceTargetState, setSourceTargetState] = useState<"draft" | "published">("draft");
  const [aliasId, setAliasId] = useState("");
  const [opaqueAlias, setOpaqueAlias] = useState("corpus-source-01");
  const [publicTitle, setPublicTitle] = useState("Controlled source 01");
  const [revisionChecksum, setRevisionChecksum] = useState("");

  function issue(): void {
    const ownerReason = reason.trim();
    if (ownerReason.length < 3) throw new Error("Enter the audited owner reason above first.");
    const evidence = {
      expectedVersion,
      reason: ownerReason,
      idempotencyKey: crypto.randomUUID(),
    };
    if (kind === "quota") {
      onSubmit(
        {
          ...evidence,
          definitionKind: "quota",
          definition: {
            quotaProfileId: resourceId,
            code: quotaCode,
            version,
            targetState: quotaTargetState,
            maxFileBytes,
            maxFilesPerJob,
            maxPendingIngressBytes,
            maxRetainedSources,
            maxActiveJobs,
            maxQueuedOrRunningJobs,
            maxProviderJobsPerDay,
            maxResultBytes,
            providerTokenLimit,
            providerBudgetMicrousd,
          },
        },
        `Quota definition v${version} was queued with its computed checksum.`,
      );
      return;
    }
    if (kind === "profile") {
      onSubmit(
        {
          ...evidence,
          definitionKind: "profile",
          definition: {
            processingProfileId: resourceId,
            familyId,
            version,
            displayName,
            targetState: profileTargetState,
            allowedSourceModes: [sourceMode],
            allowedRequestKinds: [...requestKinds],
            retrievalLimit,
            outputCharacterLimit,
            citationExcerptLimit,
            providerTokenLimit,
            providerBudgetMicrousd,
            semanticProcessingAllowed: providerEnabled,
            ontologyChecksum,
            terminologyChecksum,
            readingProtocolChecksum,
            systemPromptChecksum,
            modelPolicy: {
              policyVersion: "agng-model-policy-v1",
              id: modelPolicyId,
              model,
              inputMicrousdPerMillionTokens: inputPrice,
              outputMicrousdPerMillionTokens: outputPrice,
            },
            maxInputTokens,
            maxOutputTokens,
          },
        },
        `Processing profile v${version} was queued with nested model and definition checksums.`,
      );
      return;
    }
    onSubmit(
      {
        ...evidence,
        definitionKind: "source",
        definition: {
          sourceReleaseId: resourceId,
          familyId,
          processingProfileId,
          version,
          targetState: sourceTargetState,
          aliases: [
            {
              aliasId,
              opaqueAlias,
              publicTitle,
              revisionChecksum,
              citationExcerptLimit,
            },
          ],
        },
      },
      `Source release v${version} was queued with one exact revision-bound alias.`,
    );
  }

  function loadBoundedProviderPilot(): void {
    setQuotaCode("private_provider_pilot");
    setQuotaTargetState("active");
    setMaxProviderJobsPerDay(2);
    setProviderTokenLimit(20_000);
    setProviderBudgetMicrousd(100_000);
    setProfileTargetState("published");
    setDisplayName("Member uploads · bounded provider pilot");
    setSourceMode("member_uploads");
    setRequestKinds(["chat", "monograph"]);
    setProviderEnabled(true);
    setModelPolicyId("gpt-5.6-terra-standard-2026-07-15");
    setModel("gpt-5.6-terra");
    setInputPrice(2_500_000);
    setOutputPrice(15_000_000);
    setMaxInputTokens(12_000);
    setMaxOutputTokens(2_000);
  }

  return (
    <section className="card card-pad" style={{ gridColumn: "1 / -1" }}>
      <p className="eyebrow">Strict definition publication</p>
      <h2>Create a checksummed typed definition</h2>
      <p className="muted" style={{ fontSize: 13 }}>
        Every field is validated by its dedicated contract. The model-policy and definition
        checksums are computed locally; this form does not accept raw JSON or caller-supplied
        definition hashes.
      </p>
      <div className="grid four" style={{ marginTop: 14 }}>
        <label>
          <span className="label">Definition kind</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as DefinitionKind)}>
            <option value="quota">quota</option>
            <option value="profile">processing profile</option>
            <option value="source">source release</option>
          </select>
        </label>
        <TextField label="Definition UUID" value={resourceId} onChange={setResourceId} />
        <NumberField label="Version" min={1} value={version} onChange={setVersion} />
        <NumberField
          label="Expected row version"
          min={0}
          value={expectedVersion}
          onChange={setExpectedVersion}
        />
        {kind !== "quota" ? (
          <TextField label="Family UUID" value={familyId} onChange={setFamilyId} />
        ) : null}
      </div>

      {kind === "quota" ? (
        <div className="grid four" style={{ marginTop: 14 }}>
          <TextField label="Safe quota code" value={quotaCode} onChange={setQuotaCode} />
          <SelectField
            label="Target state"
            value={quotaTargetState}
            values={["draft", "active"]}
            onChange={(value) => setQuotaTargetState(value as typeof quotaTargetState)}
          />
          <NumberField
            label="Max file bytes"
            min={1}
            value={maxFileBytes}
            onChange={setMaxFileBytes}
          />
          <NumberField
            label="Max files/job"
            min={1}
            value={maxFilesPerJob}
            onChange={setMaxFilesPerJob}
          />
          <NumberField
            label="Pending ingress bytes"
            min={0}
            value={maxPendingIngressBytes}
            onChange={setMaxPendingIngressBytes}
          />
          <NumberField
            label="Retained sources"
            min={0}
            value={maxRetainedSources}
            onChange={setMaxRetainedSources}
          />
          <NumberField
            label="Active jobs"
            min={0}
            value={maxActiveJobs}
            onChange={setMaxActiveJobs}
          />
          <NumberField
            label="Queued/running jobs"
            min={0}
            value={maxQueuedOrRunningJobs}
            onChange={setMaxQueuedOrRunningJobs}
          />
          <NumberField
            label="Provider jobs/day"
            min={0}
            value={maxProviderJobsPerDay}
            onChange={setMaxProviderJobsPerDay}
          />
          <NumberField
            label="Max result bytes"
            min={1024}
            value={maxResultBytes}
            onChange={setMaxResultBytes}
          />
          <NumberField
            label="Provider token limit"
            min={0}
            value={providerTokenLimit}
            onChange={setProviderTokenLimit}
          />
          <NumberField
            label="Provider budget μUSD"
            min={0}
            value={providerBudgetMicrousd}
            onChange={setProviderBudgetMicrousd}
          />
        </div>
      ) : null}

      {kind === "profile" ? (
        <>
          <div className="grid four" style={{ marginTop: 14 }}>
            <TextField label="Display name" value={displayName} onChange={setDisplayName} />
            <SelectField
              label="Target state"
              value={profileTargetState}
              values={["draft", "published"]}
              onChange={(value) => setProfileTargetState(value as typeof profileTargetState)}
            />
            <SelectField
              label="Source mode"
              value={sourceMode}
              values={["member_uploads", "published_corpus", "published_corpus_and_member_uploads"]}
              onChange={(value) => setSourceMode(value as typeof sourceMode)}
            />
            <NumberField
              label="Retrieval limit"
              min={1}
              value={retrievalLimit}
              onChange={setRetrievalLimit}
            />
            <NumberField
              label="Output characters"
              min={256}
              value={outputCharacterLimit}
              onChange={setOutputCharacterLimit}
            />
            <NumberField
              label="Citation excerpt"
              min={0}
              value={citationExcerptLimit}
              onChange={setCitationExcerptLimit}
            />
            <NumberField
              label="Provider token limit"
              min={0}
              value={providerTokenLimit}
              onChange={setProviderTokenLimit}
            />
            <NumberField
              label="Provider budget μUSD"
              min={0}
              value={providerBudgetMicrousd}
              onChange={setProviderBudgetMicrousd}
            />
            <NumberField
              label="Max input tokens"
              min={1}
              value={maxInputTokens}
              onChange={setMaxInputTokens}
            />
            <NumberField
              label="Max output tokens"
              min={1}
              value={maxOutputTokens}
              onChange={setMaxOutputTokens}
            />
          </div>
          <fieldset style={{ marginTop: 14 }}>
            <legend className="label">Allowed request kinds</legend>
            <div className="toolbar" style={{ justifyContent: "flex-start" }}>
              {REQUEST_KINDS.map((requestKind) => (
                <label key={requestKind}>
                  <input
                    type="checkbox"
                    checked={requestKinds.includes(requestKind)}
                    onChange={(event) =>
                      setRequestKinds((current) =>
                        event.target.checked
                          ? [...current, requestKind]
                          : current.filter((value) => value !== requestKind),
                      )
                    }
                  />{" "}
                  {requestKind.replaceAll("_", " ")}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid two" style={{ marginTop: 14 }}>
            <ChecksumField
              label="Ontology checksum"
              value={ontologyChecksum}
              onChange={setOntologyChecksum}
            />
            <ChecksumField
              label="Terminology checksum"
              value={terminologyChecksum}
              onChange={setTerminologyChecksum}
            />
            <ChecksumField
              label="Reading-protocol checksum"
              value={readingProtocolChecksum}
              onChange={setReadingProtocolChecksum}
            />
            <ChecksumField
              label="System-prompt checksum"
              value={systemPromptChecksum}
              onChange={setSystemPromptChecksum}
            />
          </div>
          <label style={{ display: "block", marginTop: 14 }}>
            <input
              type="checkbox"
              checked={providerEnabled}
              onChange={(event) => setProviderEnabled(event.target.checked)}
            />{" "}
            Enable semantic provider processing (requires positive profile and quota ceilings)
          </label>
          <div className="grid four" style={{ marginTop: 14 }}>
            <TextField label="Model policy ID" value={modelPolicyId} onChange={setModelPolicyId} />
            <TextField label="Exact model" value={model} onChange={setModel} />
            <NumberField
              label="Input μUSD/million"
              min={0}
              value={inputPrice}
              onChange={setInputPrice}
            />
            <NumberField
              label="Output μUSD/million"
              min={0}
              value={outputPrice}
              onChange={setOutputPrice}
            />
          </div>
        </>
      ) : null}

      {kind === "source" ? (
        <div className="grid four" style={{ marginTop: 14 }}>
          <TextField
            label="Processing-profile UUID"
            value={processingProfileId}
            onChange={setProcessingProfileId}
          />
          <SelectField
            label="Target state"
            value={sourceTargetState}
            values={["draft", "published"]}
            onChange={(value) => setSourceTargetState(value as typeof sourceTargetState)}
          />
          <TextField label="Alias UUID" value={aliasId} onChange={setAliasId} />
          <TextField label="Opaque alias" value={opaqueAlias} onChange={setOpaqueAlias} />
          <TextField label="Public title" value={publicTitle} onChange={setPublicTitle} />
          <ChecksumField
            label="Revision checksum"
            value={revisionChecksum}
            onChange={setRevisionChecksum}
          />
          <NumberField
            label="Citation excerpt"
            min={0}
            value={citationExcerptLimit}
            onChange={setCitationExcerptLimit}
          />
        </div>
      ) : null}

      <div className="toolbar" style={{ justifyContent: "flex-start", marginTop: 14 }}>
        {kind === "quota" || kind === "profile" ? (
          <button className="button secondary" type="button" onClick={loadBoundedProviderPilot}>
            Load bounded provider pilot
          </button>
        ) : null}
        <button
          className="button secondary"
          type="button"
          onClick={() => setResourceId(crypto.randomUUID())}
        >
          Generate definition UUID
        </button>
        {kind !== "quota" ? (
          <button
            className="button secondary"
            type="button"
            onClick={() => setFamilyId(crypto.randomUUID())}
          >
            Generate family UUID
          </button>
        ) : null}
        {kind === "source" ? (
          <button
            className="button secondary"
            type="button"
            onClick={() => setAliasId(crypto.randomUUID())}
          >
            Generate alias UUID
          </button>
        ) : null}
        <button
          className="button"
          type="button"
          disabled={busy}
          onClick={() => {
            try {
              issue();
            } catch (caught) {
              onError(
                caught instanceof Error ? caught.message : "The typed definition is invalid.",
              );
            }
          }}
        >
          Queue exact definition
        </button>
      </div>
    </section>
  );
}

function TextField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span className="label">{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function ChecksumField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span className="label">{label}</span>
      <input
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder="64 lowercase hexadecimal characters"
        onChange={(event) => onChange(event.target.value.toLocaleLowerCase("en-US"))}
      />
    </label>
  );
}

function NumberField({
  label,
  min,
  value,
  onChange,
}: {
  label: string;
  min: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label>
      <span className="label">{label}</span>
      <input
        type="number"
        min={min}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function SelectField({
  label,
  value,
  values,
  onChange,
}: {
  label: string;
  value: string;
  values: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span className="label">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {values.map((item) => (
          <option key={item} value={item}>
            {item.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </label>
  );
}
