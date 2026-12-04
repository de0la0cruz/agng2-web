import type { ArtifactKind, CoverageMode } from "@agng/ai";
import {
  SOURCE_FOLDER_FILE_COUNT,
  SOURCE_FOLDER_OVERLAY_ID,
  SOURCE_FOLDER_OVERLAY_SHA256,
  SOURCE_FOLDER_OVERLAY_VERSION,
} from "@agng/regex-ontology";
import type { SynthesisRecipe } from "@agng/shared";

import { ONTOLOGY_COMPONENTS, RUNTIME_ONTOLOGY } from "./ontology-runtime";

const REGISTER_PROBE =
  "• AntiGod_:_NotGod • AG:NG para-real monad archive field modulation relationally local register";

export interface OntologyPhilosophyInput {
  recipe: SynthesisRecipe;
  artifactKind?: ArtifactKind | undefined;
  title?: string | undefined;
  coverageMode?: CoverageMode | undefined;
  goal: string;
  outline: string;
  regexScope:
    | "recommended_high_specificity_alternation"
    | "curated_architecture_alternation"
    | "defined_terms_alternation"
    | "comprehensive_named_phrases_alternation";
  categories: string[];
  sourceLabels: readonly string[];
}

export interface OntologyMatchLine {
  canonicalTerm: string;
  matchedSurfaceForm: string;
  origin: string;
  overlayId?: string;
  categories: readonly string[];
}

export function collectPhilosophyMatches(
  text: string,
  input: OntologyPhilosophyInput,
): OntologyMatchLine[] {
  const matches = RUNTIME_ONTOLOGY.match(text.slice(0, 8_000), {
    documentId: "philosophy-synthesis",
    revisionId: "regex-source-28",
    scope: input.regexScope,
    categories: input.categories,
  });
  const seen = new Set<string>();
  const lines: OntologyMatchLine[] = [];
  for (const match of matches) {
    const key = `${match.canonicalTerm}\0${match.matchedSurfaceForm}\0${match.origin}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push({
      canonicalTerm: match.canonicalTerm,
      matchedSurfaceForm: match.matchedSurfaceForm,
      origin: match.origin,
      ...(match.overlayId ? { overlayId: match.overlayId } : {}),
      categories: [match.category],
    });
  }
  return lines;
}

export function composeOntologyGroundedPhilosophy(
  input: OntologyPhilosophyInput,
  createdAt: string,
): string {
  const title =
    input.title?.trim() ||
    (input.artifactKind === "monograph"
      ? "A Philosophical Paper on Register, Para-real, Monad, and Archive"
      : "Source-Grounded Philosophical Synthesis");
  const probe = [input.goal, input.outline, input.sourceLabels.join("\n"), REGISTER_PROBE]
    .filter(Boolean)
    .join("\n");
  const matches = collectPhilosophyMatches(probe, input);
  const overlayHits = matches.filter((match) => match.origin === "source_folder_calibration");
  const registerHits = matches.filter((match) => {
    const categories = match.categories ?? [];
    if (
      categories.some((category) =>
        [
          "register_architecture",
          "monad_node_mode_mood_token",
          "archive_trace_information_and_artifact",
          "system_names_and_operators",
        ].includes(category),
      )
    ) {
      return true;
    }
    const blob = `${match.canonicalTerm} ${match.matchedSurfaceForm}`;
    return /AntiGod|AG:NG|AG\|NG|para-real|monad|archive/iu.test(blob);
  });
  const correspondenceList = matches
    .slice(0, 40)
    .map(
      (match) =>
        `- \`${match.matchedSurfaceForm}\` → **${match.canonicalTerm}** (${match.origin}${match.overlayId ? ` / ${match.overlayId}` : ""}; ${match.categories.join(", ")})`,
    )
    .join("\n");
  const overlayList =
    overlayHits.length > 0
      ? overlayHits
          .slice(0, 20)
          .map((match) => `- \`${match.matchedSurfaceForm}\` as lexical correspondence only`)
          .join("\n")
      : "- No source-folder overlay surfaces were lexically attested in this run's goal, outline, or selected labels.";
  const outlineLines = input.outline
    .split(/\r?\n/gu)
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/u, "").trim())
    .filter(Boolean)
    .slice(0, 12);
  const outlineBlock =
    outlineLines.length > 0
      ? outlineLines.map((line) => `- ${line}`).join("\n")
      : "- Register, para-real, monad, and archive as lexical disciplines rather than verdicts.";

  return `# ${title}

Generated: ${createdAt}

This is a philosophical paper produced by the Regular Exchange / Arm A App synthesize path. It is grounded in the composed regex runtime, including \`regex-source-28-calibration@${SOURCE_FOLDER_OVERLAY_VERSION}\`. Regex hits establish lexical occurrence only. Corpus names are correspondences, not truth verdicts. C01–C18 is archived history, not the live pin.

## I. Method

The paper uses the \`${input.regexScope}\` scope${input.categories.length ? ` and categories ${input.categories.join(", ")}` : " across the fourteen retained categories"}. Register discipline is applied as category regex or anchored co-occurrence with **AG:NG**, **para-real**, **monad**, and **archive**. Field modulation remains the preferred analytical object: observable change in relational availability, not a hidden cause. The operative scale is relationally local.

Goal supplied to the App: ${input.goal.trim() || "organize the selected source architecture faithfully"}.

Requested outline:

${outlineBlock}

## II. Register

${
  registerHits.some(
    (match) =>
      match.canonicalTerm.includes("AntiGod") || match.matchedSurfaceForm.includes("AG:NG"),
  )
    ? "The axiomatic name **• AntiGod_:_NotGod •** and acronym **AG:NG** occur as lexical operators in the composed vocabulary. *AntiGod_in_NotGod* and *Sir Aging* remain inflections. **AG|NG** marks transcendent difference and does not replace the standard name."
    : "The run did not lexically attest the axiomatic name in the supplied goal text; the runtime still binds **• AntiGod_:_NotGod •** / **AG:NG** as the architecture's standard operators."
}

Register is a constraint on how terms may be used together, not a proof that a referent exists. Monad/node/mode/mood/token distinctions stay separate unless a source phrase itself joins them. Archive names a trace or entry surface, not a completed metaphysical store.

## III. Para-real, monad, archive

Para-real language is treated as a register of appearance and complement, not as consent, command, telepathy, or external fact. Where \`Para-real prompt\` or \`Para-real complement\` occur, they are headings from the source-folder overlay, not verdicts about the para-real.

Monad language is kept at the level of attested node/mode talk. The generic phrase “the monad” is not promoted. Archive language is kept at attested entry or consent-archive headings such as \`Archive Entry II\` or \`Recursive Consent Archive\` when those surfaces match. Those names do not authorize a cutover, lease, or host start.

## IV. Source-folder correspondences

Overlay \`${SOURCE_FOLDER_OVERLAY_ID}@${SOURCE_FOLDER_OVERLAY_VERSION}\` (sha \`${SOURCE_FOLDER_OVERLAY_SHA256}\`, ${SOURCE_FOLDER_FILE_COUNT} inventoried REGEX SOURCE files) may contribute surfaces such as HoloGenesis, HoloBrain, or Holographic Bitcoin. They appear here only if lexically attested in this run:

${overlayList}

Holobrain/HoloGenesis and TET-family titles remain lexical correspondences. C01–C18 is archived history, not the live pin. They do not seal a product path.

## V. Lexical correspondences observed in this run

${correspondenceList || "- No controlled-vocabulary surfaces were attested in the supplied goal, outline, or labels."}

## VI. Limits

This draft does not reconstruct absent originals, does not flatten variant formulations, and does not convert resonance into fact. The three mock-selected files are ontology artifacts. The 28-file REGEX SOURCE corpus is the live Library / Suite / Registry foundation; archived C01–C18 is history, not the live pin. Hits remain lexical correspondences, not truth verdicts. Recipe: \`${input.recipe}\`${input.artifactKind ? `; artifact kind: \`${input.artifactKind}\`` : ""}${input.coverageMode ? `; coverage: \`${input.coverageMode}\`` : ""}. Runtime checksum: \`${RUNTIME_ONTOLOGY.runtimeChecksum}\`. Components: ${ONTOLOGY_COMPONENTS.map((component) => `${component.id}@${component.version}`).join(", ")}.
`;
}
