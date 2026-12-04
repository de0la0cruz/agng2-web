import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { ADVANCED_COMMAND_KINDS } from "./cloud-control-command";

describe("owner-only provider uncertainty resolution surface", () => {
  it("exposes both exact-dashboard and conservative-maximum workflows with stable retry identity", async () => {
    const component = await readFile(
      new URL(
        "../app/(workspace)/cloud-control/provider-uncertainty-resolution.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    const page = await readFile(
      new URL("../app/(workspace)/cloud-control/page.tsx", import.meta.url),
      "utf8",
    );

    expect(ADVANCED_COMMAND_KINDS).toContain("resolve_provider_uncertainty");
    expect(component).toContain('"exact_provider_dashboard"');
    expect(component).toContain('"conservative_maximum"');
    expect(component).toContain("providerAuthorizationId");
    expect(component).toContain("resolutionEvidenceSha256");
    expect(component).toContain("accountedMicrousd");
    expect(component).toContain("jobRowVersion");
    expect(component).toContain("operationId.current ||=");
    expect(component).toContain("I confirm accounting the full authorized maximum");
    expect(component).toContain("bounded provider-dashboard receipt or export");
    expect(component).toContain("canonical owner reconciliation note");
    expect(component).toContain("outside this repository and chat");
    expect(page).toContain("<ProviderUncertaintyResolution");
    expect(page).toContain("state?.resources.providerUncertaintyIncidents");
  });

  it("keeps the incident projection behind the local workspace-owner route", async () => {
    const route = await readFile(
      new URL("../app/api/cloud-control/route.ts", import.meta.url),
      "utf8",
    );
    const localControl = await readFile(new URL("./cloud-control.ts", import.meta.url), "utf8");
    expect(route).toContain("requireWorkspaceOwner");
    expect(route).toContain("privateNoStore");
    expect(localControl).toContain("providerUncertaintyIncidents");
  });
});
