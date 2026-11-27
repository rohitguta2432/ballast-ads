import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";

import type { AdEntity, Goals, MetaAdAccount, MetaPage, SignalOut } from "../types";
import { findRows, minorUnitFactor, type EntityChange, type MetaAdsClient } from "./client";

export const META_MCP_URL = process.env.META_MCP_URL ?? "https://mcp.facebook.com/ads";

/**
 * Live client for Meta's hosted Ads MCP server (https://mcp.facebook.com/ads).
 *
 * Tool names come from Meta's docs (ads_get_ad_entities, ads_update_entity,
 * ads_activate_entity). Argument shapes can differ by account rollout, so
 * run `pnpm meta:tools` to print your account's schemas, and override with
 * META_ENTITIES_ARGS (JSON) if needed. Meta returns budgets in minor units
 * (cents); this client converts to and from major units.
 */
export class LiveMetaClient implements MetaAdsClient {
  readonly mode = "live" as const;
  readonly currency: string;
  readonly goals: Goals;
  readonly simTime = null;
  accountName: string;

  constructor(
    private readonly token: string,
    readonly accountId: string,
    opts: { accountName?: string; currency?: string; goals?: Goals } = {},
  ) {
    this.accountName = opts.accountName || accountId;
    this.currency = opts.currency || "USD";
    this.goals = opts.goals ?? { target_cpa: 30, target_roas: 2.5 };
  }

  private call(name: string, args: Record<string, unknown>): Promise<unknown> {
    return callMetaTool(this.token, name, args);
  }

  callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.call(name, args);
  }

  listTools() {
    return withMetaClient(this.token, async (c) => (await c.listTools()).tools.map((t) => ({ name: t.name, description: t.description })));
  }

  async listPages(): Promise<MetaPage[]> {
    const raw = await this.call("ads_get_ad_account_pages", { ad_account_id: this.accountId });
    return findRows(raw)
      .map((r) => ({ id: String(r.id ?? r.page_id ?? ""), name: String(r.name ?? r.page_name ?? r.id ?? "") }))
      .filter((p) => p.id);
  }

  async listEntities(): Promise<AdEntity[]> {
    const override = process.env.META_ENTITIES_ARGS ? JSON.parse(process.env.META_ENTITIES_ARGS) : null;
    const args = override ?? {
      ad_account_id: this.accountId,
      level: "adset",
      fields: ["id", "name", "status", "effective_status", "daily_budget", "campaign_name", "learning_stage_info"],
      insights_fields: ["spend", "impressions", "clicks", "actions", "action_values"],
      date_preset: "today",
    };
    const raw = await this.call("ads_get_ad_entities", args);
    const factor = minorUnitFactor(this.currency);
    return findRows(raw)
      .map((r) => normaliseEntity(r, factor))
      .filter((e): e is AdEntity => e !== null);
  }

  async updateEntity(id: string, change: EntityChange) {
    if (change.status === "active") {
      await this.call("ads_activate_entity", { entity_id: id });
    }
    const fields: Record<string, unknown> = {};
    if (change.daily_budget !== undefined) fields.daily_budget = Math.round(change.daily_budget * minorUnitFactor(this.currency));
    if (change.status === "paused") fields.status = "PAUSED";
    if (Object.keys(fields).length > 0) {
      await this.call("ads_update_entity", { entity_id: id, ...fields });
    }
    return { ok: true, detail: `Meta updated ${id}: ${JSON.stringify(change)}` };
  }

  /** Last cumulative "today" totals per ad set, so the engine gets per-interval deltas. */
  private last = new Map<string, { day: string; spend: number; impressions: number; clicks: number; conversions: number }>();

  async collectSignals(): Promise<SignalOut[]> {
    const day = new Date().toISOString().slice(0, 10);
    return (await this.listEntities()).map((e) => {
      const prev = this.last.get(e.id);
      const base = prev && prev.day === day ? prev : { spend: 0, impressions: 0, clicks: 0, conversions: 0 };
      this.last.set(e.id, { day, spend: e.spend_today, impressions: e.impressions_today, clicks: e.clicks_today, conversions: e.conversions_today });
      return {
        account_id: this.accountId,
        entity_id: e.id,
        spend: Math.max(0, e.spend_today - base.spend),
        impressions: Math.max(0, e.impressions_today - base.impressions),
        clicks: Math.max(0, e.clicks_today - base.clicks),
        conversions: Math.max(0, e.conversions_today - base.conversions),
        daily_budget: e.daily_budget,
        in_learning: e.in_learning,
      };
    });
  }
}

async function withMetaClient<T>(token: string, fn: (c: MCPClient) => Promise<T>): Promise<T> {
  const client = await createMCPClient({
    transport: {
      type: "http",
      url: META_MCP_URL,
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
    },
    clientName: "ballast",
  });
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

export async function callMetaTool(token: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  return withMetaClient(token, async (c) => {
    const res = await c.callTool({ name, arguments: args });
    if ("isError" in res && res.isError) {
      throw new Error(`${name} failed: ${textOf(res)}`);
    }
    if ("structuredContent" in res && res.structuredContent) return res.structuredContent;
    const text = textOf(res);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  });
}

/** Used by the Account page before anything is saved: does this token work, and which ad accounts can it see? */
export async function probeToken(token: string): Promise<{ tools: number; accounts: MetaAdAccount[] }> {
  return withMetaClient(token, async (c) => {
    const tools = (await c.listTools()).tools;
    const res = await c.callTool({ name: "ads_get_ad_accounts", arguments: {} });
    if ("isError" in res && res.isError) throw new Error(`ads_get_ad_accounts failed: ${textOf(res)}`);
    let raw: unknown = "structuredContent" in res && res.structuredContent ? res.structuredContent : textOf(res);
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        /* keep text */
      }
    }
    const accounts = findRows(raw)
      .map((r) => {
        const rawId = String(r.id ?? r.account_id ?? r.ad_account_id ?? "");
        return {
          id: rawId && !rawId.startsWith("act_") ? `act_${rawId}` : rawId,
          name: String(r.name ?? r.account_name ?? rawId),
          currency: String(r.currency ?? "USD"),
        };
      })
      .filter((a) => a.id);
    return { tools: tools.length, accounts };
  });
}

function textOf(res: unknown): string {
  const content = (res as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

function num(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(n) ? n : 0;
}

function actionValue(list: unknown, type: string): number {
  if (!Array.isArray(list)) return 0;
  const hit = list.find((a) => a && typeof a === "object" && (a as { action_type?: string }).action_type === type);
  return hit ? num((hit as { value?: unknown }).value) : 0;
}

function normaliseEntity(r: Record<string, unknown>, factor: number): AdEntity | null {
  const id = r.id ?? r.adset_id ?? r.entity_id;
  if (!id) return null;
  const insights = (Array.isArray((r.insights as { data?: unknown[] })?.data) ? (r.insights as { data: unknown[] }).data[0] : r.insights ?? r) as Record<string, unknown>;
  const status = String(r.effective_status ?? r.status ?? "PAUSED").toUpperCase();
  const learning = (r.learning_stage_info as { status?: string } | undefined)?.status;
  return {
    id: String(id),
    name: String(r.name ?? id),
    campaign: String(r.campaign_name ?? (r.campaign as { name?: string })?.name ?? ""),
    status: status === "ACTIVE" ? "active" : "paused",
    daily_budget: num(r.daily_budget) / factor,
    spend_today: num(insights?.spend),
    impressions_today: num(insights?.impressions),
    clicks_today: num(insights?.clicks),
    conversions_today: actionValue(insights?.actions, "purchase") || actionValue(insights?.actions, "offsite_conversion.fb_pixel_purchase"),
    revenue_today: actionValue(insights?.action_values, "purchase"),
    in_learning: learning === "LEARNING",
  };
}
