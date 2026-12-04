import { describe, expect, it } from "vitest";

import { SOURCE_FOLDER_OVERLAY_ID } from "@agng/regex-ontology";

import { composeOntologyGroundedPhilosophy } from "./ontology-philosophy";

describe("ontology-grounded philosophy synthesis", () => {
  it("produces a paper that cites overlay correspondences without treating them as verdicts", () => {
    const markdown = composeOntologyGroundedPhilosophy(
      {
        recipe: "custom_synthesis",
        artifactKind: "monograph",
        title: "Register Paper",
        coverageMode: "focused",
        goal: "Write a philosophical paper on AG:NG register, para-real, monad, and archive, noting HoloGenesis and Holographic Bitcoin only as lexical correspondences.",
        outline: "Register\nPara-real prompt\nMonad\nRecursive Consent Archive",
        regexScope: "recommended_high_specificity_alternation",
        categories: [],
        sourceLabels: ["Phenomenological_Differential_Topologics_Regex_Guide.md"],
      },
      "2026-08-18T00:00:00.000Z",
    );
    expect(markdown).toContain("philosophical paper");
    expect(markdown).toContain("lexical occurrence only");
    expect(markdown).toContain(SOURCE_FOLDER_OVERLAY_ID);
    expect(markdown).toMatch(/HoloGenesis|Para-real prompt|Recursive Consent Archive|Holographic Bitcoin/u);
    expect(markdown).toContain("not truth verdicts");
  });
});
