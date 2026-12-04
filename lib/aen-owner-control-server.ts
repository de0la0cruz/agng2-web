import type { AenOwnerControlAction, AenOwnerControlView } from "./aen-owner-control";
import { AEN_OWNER_CONTROL_VIEW_VERSION } from "./aen-owner-control";

export interface AenLocalOperatorObservation {
  readonly lifecycle: "STOPPED" | "STARTING" | "RUNNING" | "STOPPING" | "DEGRADED";
  readonly startPermitted: boolean;
  readonly stopPermitted: boolean;
}

/**
 * Server-only authority seam for the loopback owner operator. Implementations
 * must authenticate and validate their local transport before returning an
 * observation. No transport response is passed directly to the browser.
 */
export interface AenLocalOperatorClient {
  status(): Promise<AenLocalOperatorObservation | null>;
  command(action: AenOwnerControlAction): Promise<AenLocalOperatorObservation>;
}

export class AenLocalOperatorUnavailableError extends Error {
  constructor() {
    super("The local AEN operator is unavailable.");
    this.name = "AenLocalOperatorUnavailableError";
  }
}

/**
 * Safe default until the separately reviewed operator endpoint is present.
 * It performs no filesystem, socket, process, or network operation.
 */
export function createUnavailableAenLocalOperatorClient(): AenLocalOperatorClient {
  return Object.freeze({
    status: async () => null,
    command: async () => {
      throw new AenLocalOperatorUnavailableError();
    },
  });
}

export function projectAenOwnerControlView(candidate: unknown): AenOwnerControlView {
  const observation = parseObservation(candidate);
  if (observation === null) return unavailableView();

  switch (observation.lifecycle) {
    case "STOPPED":
      return view("stopped", observation.startPermitted, false, "Local AEN devnet is stopped.");
    case "STARTING":
      return view(
        "starting",
        false,
        observation.stopPermitted,
        "Local AEN devnet start is in progress.",
      );
    case "RUNNING":
      return view(
        "running",
        false,
        observation.stopPermitted,
        "Local AEN devnet is running under the owner operator.",
      );
    case "STOPPING":
      return view("stopping", false, false, "Local AEN devnet stop is in progress.");
    case "DEGRADED":
      return view(
        "degraded",
        false,
        observation.stopPermitted,
        "Local AEN operator requires attention.",
      );
  }
}

export function unavailableAenOwnerControlView(): AenOwnerControlView {
  return unavailableView();
}

function unavailableView(): AenOwnerControlView {
  return Object.freeze({
    viewVersion: AEN_OWNER_CONTROL_VIEW_VERSION,
    availability: "unavailable",
    lifecycle: "unavailable",
    canStart: false,
    canStop: false,
    summary: "Local AEN operator is unavailable.",
  });
}

function parseObservation(candidate: unknown): AenLocalOperatorObservation | null {
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const record = candidate as Record<string, unknown>;
  if (
    !["STOPPED", "STARTING", "RUNNING", "STOPPING", "DEGRADED"].includes(
      String(record.lifecycle),
    ) ||
    typeof record.startPermitted !== "boolean" ||
    typeof record.stopPermitted !== "boolean"
  ) {
    return null;
  }
  return {
    lifecycle: record.lifecycle as AenLocalOperatorObservation["lifecycle"],
    startPermitted: record.startPermitted,
    stopPermitted: record.stopPermitted,
  };
}

function view(
  lifecycle: Exclude<AenOwnerControlView["lifecycle"], "unavailable">,
  canStart: boolean,
  canStop: boolean,
  summary: string,
): AenOwnerControlView {
  return Object.freeze({
    viewVersion: AEN_OWNER_CONTROL_VIEW_VERSION,
    availability: "available",
    lifecycle,
    canStart,
    canStop,
    summary,
  });
}
