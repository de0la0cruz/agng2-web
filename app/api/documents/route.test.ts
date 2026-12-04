import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import type { ExactSearch } from "@agng/shared";

import { filterDocuments } from "../../../lib/document-search";
import type { MockDocument } from "../../../lib/mock-store";
import { GET } from "./route";

const authenticatedHeaders = { cookie: "agng_mock_session=authenticated" };

async function search(parameters: Record<string, string>): Promise<MockDocument[]> {
  const url = new URL("http://localhost/api/documents");
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  const response = await GET(new NextRequest(url, { headers: authenticatedHeaders }));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { documents: MockDocument[] };
  return body.documents;
}

describe("mock document search route", () => {
  it("finds an exact filename deterministically", async () => {
    const documents = await search({
      exactName: "Phenomenological_Differential_Topologics_Regex_Database.json",
    });

    expect(documents.map((document) => document.id)).toEqual(["doc_regex_database"]);
  });

  it("supports partial and fuzzy filename lookup", async () => {
    const partial = await search({ query: "Topologics_Terms" });
    expect(partial[0]?.id).toBe("doc_terms");
    expect(partial.some((document) => document.id === "doc_terms")).toBe(true);

    const fuzzy = await search({
      query: "Phenomenological_Differntial_Topologics_Terms.txt",
    });
    expect(fuzzy[0]?.id).toBe("doc_terms");
    expect(fuzzy.some((document) => document.id === "doc_terms")).toBe(true);
  });

  it("filters by normalized path prefix", async () => {
    const documents = await search({
      pathPrefix: "/agng sources/phenomenological_differential_topologics_terms",
    });

    expect(documents.map((document) => document.id)).toEqual(["doc_terms"]);
  });

  it("filters extensions case-insensitively", async () => {
    const documents = await search({ extension: ".JSON" });
    expect(documents.map((document) => document.id)).toEqual(["doc_regex_database"]);
  });

  it("applies inclusive modification-date boundaries", async () => {
    const atBoundary = await search({ modifiedAfter: "2026-07-13T16:00:00.000Z" });
    expect(atBoundary).toHaveLength(3);

    const afterBoundary = await search({ modifiedAfter: "2026-07-13T16:00:00.001Z" });
    expect(afterBoundary).toEqual([]);
  });

  it("resolves an exact Dropbox file identifier", async () => {
    const documents = await search({ dropboxFileId: "id:agng-regex-guide" });
    expect(documents.map((document) => document.id)).toEqual(["doc_regex_guide"]);
  });

  it("returns every duplicate-name candidate in stable path order", () => {
    const documents = [
      mockDocument("doc_b", "/B/Guide.md", "searchable"),
      mockDocument("doc_a", "/A/Guide.md", "searchable"),
    ];

    expect(
      filterDocuments(documents, searchInput({ exactName: "guide.md" })).map(
        (document) => document.id,
      ),
    ).toEqual(["doc_a", "doc_b"]);
  });

  it("keeps unsupported files discoverable for status inspection", () => {
    const unsupported = mockDocument("doc_unsupported", "/Sources/Legacy.md", "unsupported");

    expect(filterDocuments([unsupported], searchInput({ query: "Legacy" }))).toEqual([unsupported]);
  });
});

function searchInput(input: Partial<ExactSearch>): ExactSearch {
  return { query: "", ...input };
}

function mockDocument(id: string, path: string, status: MockDocument["status"]): MockDocument {
  return {
    id,
    dropboxFileId: `id:${id}`,
    revision: "rev_1",
    name: path.slice(path.lastIndexOf("/") + 1),
    path,
    extension: ".md",
    bytes: 128,
    modifiedAt: "2026-07-13T16:00:00.000Z",
    status,
    selected: false,
    regexHits: 0,
    checksum: "a".repeat(64),
  };
}
