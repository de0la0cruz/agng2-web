export const AEN_OWNER_CONTROL_VIEW_VERSION = "agng-aen-owner-control-view-v1" as const;

export type AenOwnerControlLifecycle =
  | "unavailable"
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "degraded";

export interface AenOwnerControlView {
  readonly viewVersion: typeof AEN_OWNER_CONTROL_VIEW_VERSION;
  readonly availability: "unavailable" | "available";
  readonly lifecycle: AenOwnerControlLifecycle;
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly summary: string;
}

export interface AenOwnerControlResponse {
  readonly control: AenOwnerControlView;
}

export type AenOwnerControlAction = "start" | "stop";
