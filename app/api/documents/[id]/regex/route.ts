import { and, asc, eq, inArray, or } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  activeDocumentVersions,
  ontologyComponents,
  ontologyHyperedges,
  ontologyRecursionArchitectures,
  ontologyRelations,
  ontologySenses,
  regexCategories,
  regexTermHits,
  regexTerms,
} from "@agng/db";

import { getDatabaseHandle, requireProductionSession } from "../../../../../lib/auth";
import {
  enforceRateLimit,
  isMockMode,
  jsonError,
  requireMockSession,
} from "../../../../../lib/http";

const mockMatches = [
  {
    id: "mock-canonical",
    canonicalTerm: "• AntiGod_:_NotGod •",
    surfaceForm: "• AntiGod_:_NotGod •",
    relationship: "canonical",
    category: "system_names_and_operators",
    scope: "recommended_high_specificity_alternation",
    context: "The standard axiomatic name is • AntiGod_:_NotGod •.",
    locator: { lineStart: 42, lineEnd: 42 },
    origin: "corpus_database",
    ontologyComponents: [],
  },
  {
    id: "mock-acronym",
    canonicalTerm: "• AntiGod_:_NotGod •",
    surfaceForm: "AG:NG",
    relationship: "alias",
    category: "system_names_and_operators",
    scope: "recommended_high_specificity_alternation",
    context: "AG:NG is the standard acronym.",
    locator: { lineStart: 43, lineEnd: 43 },
  },
  {
    id: "mock-inflection",
    canonicalTerm: "AntiGod_in_NotGod",
    surfaceForm: "Sir Aging",
    relationship: "inflection",
    category: "system_names_and_operators",
    scope: "recommended_high_specificity_alternation",
    context: "Sir Aging is an inflection, not a replacement.",
    locator: { lineStart: 44, lineEnd: 44 },
  },
];

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    enforceRateLimit(request, "regex-inspector", 120);
    const { id } = await context.params;
    if (isMockMode()) {
      requireMockSession(request);
      return NextResponse.json({ matches: mockMatches });
    }
    z.uuid().parse(id);
    const session = await requireProductionSession(request);
    const db = getDatabaseHandle().db;
    const matches = await db
      .select({
        id: regexTermHits.id,
        canonicalTerm: regexTerms.canonicalTerm,
        surfaceForm: regexTermHits.matchedSurfaceForm,
        relationship: regexTermHits.relationship,
        category: regexCategories.key,
        scope: regexTermHits.scope,
        context: regexTermHits.boundedContext,
        locator: regexTermHits.locator,
        origin: regexTermHits.origin,
        stableConceptId: regexTermHits.stableConceptId,
        matchRanking: regexTermHits.matchRanking,
        conceptProvenance: regexTermHits.conceptProvenance,
        componentId: ontologyComponents.componentKey,
        componentVersion: ontologyComponents.version,
        componentSha256: ontologyComponents.artifactSha256,
        componentDatabaseId: ontologyComponents.id,
      })
      .from(regexTermHits)
      .innerJoin(
        activeDocumentVersions,
        and(
          eq(activeDocumentVersions.tenantId, regexTermHits.tenantId),
          eq(activeDocumentVersions.documentId, regexTermHits.documentId),
          eq(activeDocumentVersions.documentVersionId, regexTermHits.documentVersionId),
        ),
      )
      .leftJoin(ontologyComponents, eq(ontologyComponents.id, regexTermHits.ontologyComponentId))
      .innerJoin(
        regexTerms,
        and(
          eq(regexTerms.regexDatabaseVersionId, regexTermHits.regexDatabaseVersionId),
          eq(regexTerms.id, regexTermHits.regexTermId),
        ),
      )
      .innerJoin(
        regexCategories,
        and(
          eq(regexCategories.regexDatabaseVersionId, regexTerms.regexDatabaseVersionId),
          eq(regexCategories.id, regexTerms.categoryId),
        ),
      )
      .where(and(eq(regexTermHits.tenantId, session.tenantId), eq(regexTermHits.documentId, id)))
      .orderBy(asc(regexTermHits.characterStart))
      .limit(100);
    const stableConceptIds = [
      ...new Set(
        matches.flatMap((match) =>
          typeof match.stableConceptId === "string" ? [match.stableConceptId] : [],
        ),
      ),
    ];
    const componentDatabaseIds = [
      ...new Set(
        matches.flatMap((match) =>
          typeof match.componentDatabaseId === "string" ? [match.componentDatabaseId] : [],
        ),
      ),
    ];
    const conceptRefs = stableConceptIds.map((conceptId) => `concept:${conceptId}`);
    const [senses, relations, hyperedges, recursions] =
      stableConceptIds.length === 0 || componentDatabaseIds.length === 0
        ? [[], [], [], []]
        : await Promise.all([
            db
              .select({
                stableConceptId: ontologySenses.stableConceptId,
                stableSenseId: ontologySenses.stableSenseId,
                definition: ontologySenses.definition,
                sourceId: ontologySenses.sourceId,
                sourceSha256: ontologySenses.sourceSha256,
                locator: ontologySenses.locator,
                sourcePostures: ontologySenses.sourcePostures,
                grammaticalPolarity: ontologySenses.grammaticalPolarity,
                referentStatus: ontologySenses.referentStatus,
                authorityRank: ontologySenses.authorityRank,
                scale: ontologySenses.scale,
                voiceProvenance: ontologySenses.voiceProvenance,
                reviewState: ontologySenses.reviewState,
              })
              .from(ontologySenses)
              .where(inArray(ontologySenses.stableConceptId, stableConceptIds))
              .orderBy(asc(ontologySenses.stableSenseId)),
            db
              .select({
                stableRelationId: ontologyRelations.stableRelationId,
                sourceRef: ontologyRelations.sourceRef,
                predicate: ontologyRelations.predicate,
                targetRef: ontologyRelations.targetRef,
                negative: ontologyRelations.negative,
                runtimeExpandable: ontologyRelations.runtimeExpandable,
                guardrail: ontologyRelations.guardrail,
                locators: ontologyRelations.locators,
                reviewState: ontologyRelations.reviewState,
              })
              .from(ontologyRelations)
              .where(
                or(
                  inArray(ontologyRelations.sourceRef, conceptRefs),
                  inArray(ontologyRelations.targetRef, conceptRefs),
                ),
              ),
            db
              .select({
                stableHyperedgeId: ontologyHyperedges.stableHyperedgeId,
                predicate: ontologyHyperedges.predicate,
                endpointRefs: ontologyHyperedges.endpointRefs,
                rawClause: ontologyHyperedges.rawClause,
                locators: ontologyHyperedges.locators,
                runtimeExpandable: ontologyHyperedges.runtimeExpandable,
                guardrail: ontologyHyperedges.guardrail,
                reviewState: ontologyHyperedges.reviewState,
              })
              .from(ontologyHyperedges)
              .where(inArray(ontologyHyperedges.componentId, componentDatabaseIds)),
            db
              .select({
                stableRecursionId: ontologyRecursionArchitectures.stableRecursionId,
                architectureKey: ontologyRecursionArchitectures.architectureKey,
                sequence: ontologyRecursionArchitectures.sequence,
                locators: ontologyRecursionArchitectures.locators,
                guardrail: ontologyRecursionArchitectures.guardrail,
              })
              .from(ontologyRecursionArchitectures)
              .where(inArray(ontologyRecursionArchitectures.componentId, componentDatabaseIds)),
          ]);
    return NextResponse.json({
      matches: matches.map(({ componentDatabaseId: _componentDatabaseId, ...match }) => {
        const conceptId = match.stableConceptId;
        if (!conceptId) return match;
        const conceptRef = `concept:${conceptId}`;
        return {
          ...match,
          historicalSenses: senses.filter((sense) => sense.stableConceptId === conceptId),
          graphRelations: relations.filter(
            (relation) => relation.sourceRef === conceptRef || relation.targetRef === conceptRef,
          ),
          graphHyperedges: hyperedges.filter(
            (edge) => Array.isArray(edge.endpointRefs) && edge.endpointRefs.includes(conceptId),
          ),
          recursionMemberships: recursions.filter(
            (recursion) =>
              Array.isArray(recursion.sequence) && recursion.sequence.includes(conceptId),
          ),
        };
      }),
    });
  } catch (error) {
    return jsonError(error);
  }
}
