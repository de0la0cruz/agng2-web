import { describe, expect, it } from "vitest";

import {
  AGNG2_OWNER_CONSOLE_KEY,
  AGNG2_OWNER_CONSOLE_QUERY,
  agng2EssayTopics,
  agng2OwnerConsoleSources,
  generationToMarkdown,
  validateOwnerConsoleGeneration,
} from "./agng2-owner-console-definition";

describe("AGNG2 owner console definition", () => {
  it("binds twenty-one essays to a multi-tradition source catalog", () => {
    expect(AGNG2_OWNER_CONSOLE_KEY).toBe("owner-console.agng2.who-am-i.v1");
    expect(agng2EssayTopics).toHaveLength(21);
    expect(new Set(agng2EssayTopics.map((topic) => topic.id)).size).toBe(21);
    expect(new Set(agng2OwnerConsoleSources.map((source) => source.id)).size).toBe(
      agng2OwnerConsoleSources.length,
    );
    expect(new Set(agng2OwnerConsoleSources.map((source) => source.tradition))).toEqual(
      new Set(["CERG", "Greek", "French", "German"]),
    );
    expect(
      agng2OwnerConsoleSources.filter(
        (source) => source.tradition === "Greek" && source.url.includes("perseus.tufts.edu"),
      ).length,
    ).toBeGreaterThanOrEqual(20);
  });

  it("validates sequence and source ids before rendering", () => {
    const sourcesByTradition = (tradition: "CERG" | "Greek" | "French" | "German") =>
      agng2OwnerConsoleSources.filter((source) => source.tradition === tradition);
    const [cerg] = sourcesByTradition("CERG");
    const [greekOne, greekTwo] = sourcesByTradition("Greek");
    const [french] = sourcesByTradition("French");
    const [german] = sourcesByTradition("German");
    const generation = validateOwnerConsoleGeneration({
      schema: "agng2-owner-console-generation-v1",
      consoleKey: AGNG2_OWNER_CONSOLE_KEY,
      runId: "agng2-test-run",
      generatedAt: "2026-10-13T12:00:00.000Z",
      query: AGNG2_OWNER_CONSOLE_QUERY,
      provider: "openai",
      model: "gpt-test",
      responseId: "resp_test",
      sourceCatalogSha256: "a".repeat(64),
      status: "NON_CANONICAL_OWNER_REVIEW_GENERATION",
      green: false,
      live: false,
      title: "Who am I?",
      subtitle: "A test generation",
      opening: "O".repeat(300),
      essays: agng2EssayTopics.map((topic, index) => {
        const sourceIds = [greekOne!.id, greekTwo!.id];
        if (index < 7) sourceIds.push(cerg!.id);
        if (index < 6) sourceIds.push(french!.id);
        if (index >= 6 && index < 12) sourceIds.push(german!.id);
        return {
          id: topic.id,
          title: topic.title,
          thesis: "T".repeat(40),
          body: "B".repeat(1_200),
          sourceIds,
          tensions: ["A retained tension."],
        };
      }),
      closing: "C".repeat(300),
      methodologicalNote: "M".repeat(300),
    });
    const markdown = generationToMarkdown(generation);
    expect(markdown).toContain("## 21. The unfinished common");
    expect(markdown).toContain("NON_CANONICAL_OWNER_REVIEW_GENERATION");
    expect(markdown).toContain("NOT_GREEN / NOT_LIVE");
    expect(
      validateOwnerConsoleGeneration({
        ...generation,
        provider: "xai",
        model: "grok-3",
        responseId: "xai_test",
      }).provider,
    ).toBe("xai");
  });
});
