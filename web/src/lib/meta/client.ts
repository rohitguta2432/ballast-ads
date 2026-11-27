import type { AdEntity, EntityStatus, Goals, MetaPage, SignalOut } from "../types";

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
  /** Raw Meta Ads MCP tool call. Only guarded code paths may call write tools. */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  listTools(): Promise<Array<{ name: string; description?: string }>>;
  /** Facebook Pages the ad account can advertise as. */
  listPages(): Promise<MetaPage[]>;
}

/**
 * The id Meta returned for an object a tool just created. Only the object's own id field is
 * accepted (top level, or one level down under `data`/`result`); anything else is refused
 * rather than guessed, so a wrong id can never flow into the next call.
 */
export function extractId(result: unknown, key?: string): string | undefined {
  if (typeof result === "string") {
    try {
      return extractId(JSON.parse(result), key);
    } catch {
      const m = result.match(/"?\bid"?\s*[:=]\s*"?(\d{6,})"?/i);
      return m?.[1];
    }
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) return undefined;
  const r = result as Record<string, unknown>;
  for (const k of key ? ["id", key] : ["id"]) {
    const v = r[k];
    if ((typeof v === "string" && /^\d{6,}$/.test(v)) || (typeof v === "number" && Number.isInteger(v))) return String(v);
  }
  for (const wrap of ["data", "result"]) {
    const inner = r[wrap];
    if (inner && typeof inner === "object" && !Array.isArray(inner)) return extractId(inner, key);
  }
  return undefined;
}

/**
 * Meta amounts are in the currency's minor unit, except for currencies without one
 * (Meta's "currency offset" of 1), where the amount is in whole units.
 */
const NO_MINOR_UNIT = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
export function minorUnitFactor(currency: string): number {
  return NO_MINOR_UNIT.has(currency.toUpperCase()) ? 1 : 100;
}

/** Rows from a list-style tool result, wherever the tool put the array. */
export function findRows(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  if (raw && typeof raw === "object") {
    for (const key of ["data", "entities", "adsets", "accounts", "ad_accounts", "pages", "results", "items"]) {
      const v = (raw as Record<string, unknown>)[key];
      if (Array.isArray(v)) return v as Record<string, unknown>[];
    }
  }
  return [];
}
