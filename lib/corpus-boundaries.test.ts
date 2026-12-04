import { describe, expect, it } from "vitest";

import { planCorpusBoundaryUpdate } from "./corpus-boundaries";

describe("corpus boundary replacement", () => {
  it("pauses active roots omitted from the submitted replacement set", () => {
    expect(
      planCorpusBoundaryUpdate({
        submittedSourceRoots: ["/Sources/Current", "/sources/current"],
        submittedOutputRoot: "/Output",
        existingRoots: [
          { id: "root-current", displayPath: "/Sources/Current", status: "active" },
          { id: "root-removed", displayPath: "/Sources/Removed", status: "active" },
          { id: "root-paused", displayPath: "/Sources/Paused", status: "paused" },
        ],
      }),
    ).toEqual({
      sourceRoots: ["/Sources/Current"],
      outputRoot: "/Output",
      pauseRootIds: ["root-removed"],
    });
  });

  it("keeps omitted non-deleted roots in output-overlap protection", () => {
    expect(() =>
      planCorpusBoundaryUpdate({
        submittedSourceRoots: ["/Sources/Current"],
        submittedOutputRoot: "/Sources/Removed/Generated",
        existingRoots: [{ id: "root-removed", displayPath: "/Sources/Removed", status: "active" }],
      }),
    ).toThrow(/must not overlap a source folder/iu);
  });

  it("does not let a deleted historical root constrain a new output folder", () => {
    expect(
      planCorpusBoundaryUpdate({
        submittedSourceRoots: ["/Sources/Current"],
        submittedOutputRoot: "/Sources/Deleted/Generated",
        existingRoots: [{ id: "root-deleted", displayPath: "/Sources/Deleted", status: "deleted" }],
      }).pauseRootIds,
    ).toEqual([]);
  });
});
