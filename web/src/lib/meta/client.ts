import type { AdEntity, EntityStatus, Goals, SignalOut } from "../types";

export interface EntityChange {
  daily_budget?: number;
  status?: EntityStatus;
}

/**
 * The Meta side of Ballast. The sandbox implements it in memory; the live
 * client talks to Meta's hosted Ads MCP server. The AI never gets this
 * object directly: every write goes through the guardrail engine first.
 */
export interface MetaAdsClient {
  readonly mode: "sandbox" | "live";
  readonly accountId: string;
  readonly accountName: string;
  readonly currency: string;
  readonly goals: Goals;
  /** Simulated clock for the sandbox; null when live. */
  readonly simTime: number | null;
  listEntities(): Promise<AdEntity[]>;
  updateEntity(id: string, change: EntityChange): Promise<{ ok: boolean; detail: string }>;
  /** Fresh performance signals to stream into the engine. */
  collectSignals(): Promise<SignalOut[]>;
}
