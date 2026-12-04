import { access, readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

describe("Cloud Control exact-command owner export surface", () => {
  it("uses a self-contained exact-command form without export discovery in the snapshot", async () => {
    const [page, component, client, snapshot] = await Promise.all([
      readFile(new URL("../app/(workspace)/cloud-control/page.tsx", import.meta.url), "utf8"),
      readFile(
        new URL("../app/(workspace)/cloud-control/owner-export-retrieval.tsx", import.meta.url),
        "utf8",
      ),
      readFile(new URL("./cloud-owner-export-client.ts", import.meta.url), "utf8"),
      readFile(new URL("./cloud-control.ts", import.meta.url), "utf8"),
    ]);

    expect(page).toContain('key={queuedExportCommandId || "owner-export-retrieval"}');
    expect(page).toContain("queuedCommandId={queuedExportCommandId}");
    expect(page).toContain("setQueuedExportCommandId(response.receipt.commandId)");
    expect(component).toContain("Exact export command UUID");
    expect(component).toContain("does not list exports");
    expect(client).toContain("/api/cloud-control/exports/");
    expect(client).toContain('method: "GET"');
    expect(client).toContain('cache: "no-store"');
    expect(snapshot).not.toContain("ownerExports");
    expect(snapshot).not.toContain("cloudOwnerMemberExports");
  });

  it("does not retain the obsolete export-id route", async () => {
    await expect(
      access(
        new URL("../app/api/cloud-control/owner-exports/[exportId]/route.ts", import.meta.url),
      ),
    ).rejects.toThrow();
  });
});
