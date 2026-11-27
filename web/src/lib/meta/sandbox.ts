import type { AdEntity, EntityStatus, Goals, MetaPage, SignalOut } from "../types";
import type { EntityChange, MetaAdsClient } from "./client";

const SANDBOX_PAGE: MetaPage = { id: "100200300400", name: "Northwind Coffee" };
const OBJECTIVES = new Set(["OUTCOME_TRAFFIC", "OUTCOME_SALES", "OUTCOME_AWARENESS", "OUTCOME_LEADS", "OUTCOME_ENGAGEMENT", "OUTCOME_APP_PROMOTION"]);

/** Tools the sandbox speaks, named and shaped like Meta's Ads MCP server. */
const SANDBOX_TOOLS = [
  { name: "ads_get_ad_accounts", description: "List ad accounts" },
  { name: "ads_get_ad_account_pages", description: "List Pages an ad account can use" },
  { name: "ads_get_ad_entities", description: "List ad sets with today's insights" },
  { name: "ads_create_campaign", description: "Create a campaign (paused)" },
  { name: "ads_create_ad_set", description: "Create an ad set (paused)" },
  { name: "ads_create_creative", description: "Create an ad creative" },
  { name: "ads_create_ad", description: "Create an ad (paused)" },
  { name: "ads_update_entity", description: "Update status or budget" },
  { name: "ads_activate_entity", description: "Activate a campaign, ad set or ad (starts spend)" },
];

class SandboxToolError extends Error {}
const need = (cond: unknown, msg: string) => {
  if (!cond) throw new SandboxToolError(msg);
};

/** Small seeded PRNG so the demo account behaves the same on every run. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimEntity extends AdEntity {
  trueCpa: number;
  aov: number;
  cpm: number;
  ctr: number;
  learningHoursLeft: number;
  spikeHoursLeft: number;
}

const SEED: Array<Omit<SimEntity, "spend_today" | "impressions_today" | "clicks_today" | "conversions_today" | "revenue_today" | "spikeHoursLeft">> = [
  { id: "23851001", name: "Broad · 25–54", campaign: "Prospecting", status: "active", daily_budget: 180, trueCpa: 17, aov: 68, cpm: 9.5, ctr: 0.014, in_learning: false, learningHoursLeft: 0 },
  { id: "23851002", name: "Lookalike 1% purchasers", campaign: "Prospecting", status: "active", daily_budget: 140, trueCpa: 27, aov: 68, cpm: 11, ctr: 0.012, in_learning: false, learningHoursLeft: 0 },
  { id: "23851003", name: "Interest · Specialty coffee", campaign: "Prospecting", status: "active", daily_budget: 90, trueCpa: 55, aov: 64, cpm: 13, ctr: 0.008, in_learning: false, learningHoursLeft: 0 },
  { id: "23851004", name: "Site visitors · 7 days", campaign: "Retargeting", status: "active", daily_budget: 120, trueCpa: 13, aov: 72, cpm: 15, ctr: 0.021, in_learning: true, learningHoursLeft: 30 },
  { id: "23851005", name: "Cart abandoners · 14 days", campaign: "Retargeting", status: "active", daily_budget: 80, trueCpa: 11, aov: 75, cpm: 17, ctr: 0.024, in_learning: false, learningHoursLeft: 0 },
  { id: "23851006", name: "Gift sets · Advantage+", campaign: "Holiday gifting", status: "active", daily_budget: 300, trueCpa: 31, aov: 82, cpm: 10, ctr: 0.011, in_learning: false, learningHoursLeft: 0 },
  { id: "23851007", name: "Gift sets · Video", campaign: "Holiday gifting", status: "paused", daily_budget: 60, trueCpa: 38, aov: 82, cpm: 8, ctr: 0.009, in_learning: false, learningHoursLeft: 0 },
  { id: "23851008", name: "Brand defence", campaign: "Brand", status: "active", daily_budget: 50, trueCpa: 21, aov: 66, cpm: 7, ctr: 0.017, in_learning: false, learningHoursLeft: 0 },
];

export class SandboxAccount implements MetaAdsClient {
  readonly mode = "sandbox" as const;
  readonly accountId = "act_sandbox_1001";
  readonly accountName = "Northwind Coffee";
  readonly currency = "USD";
  readonly goals: Goals = { target_cpa: 30, target_roas: 2.5 };

  private rand = mulberry32(1001);
  private entities: SimEntity[];
  private pending: SignalOut[] = [];
  private hour = 0;
  private idSeq = 120330000001;
  private campaigns = new Map<string, { id: string; name: string; objective: string; status: EntityStatus; adsets: string[] }>();
  private creatives = new Map<string, { id: string; name: string; page_id: string; link: string }>();
  private ads = new Map<string, { id: string; name: string; adset_id: string; creative_id: string; status: EntityStatus }>();
  simTime: number;

  constructor() {
    this.entities = SEED.map((s) => ({
      ...s,
      spend_today: 0,
      impressions_today: 0,
      clicks_today: 0,
      conversions_today: 0,
      revenue_today: 0,
      spikeHoursLeft: 0,
    }));
    // Start the simulated day at 06:00 local-ish time.
    const now = Math.floor(Date.now() / 1000);
    this.simTime = now - (now % 3600) - 14 * 3600;
    // Fourteen hours of history warms up the engine's anomaly model.
    this.tick(14);
  }

  async listEntities(): Promise<AdEntity[]> {
    return this.entities.map((e) => ({
      id: e.id,
      name: e.name,
      campaign: e.campaign,
      status: e.status,
      daily_budget: e.daily_budget,
      in_learning: e.in_learning,
      spend_today: round2(e.spend_today),
      revenue_today: round2(e.revenue_today),
      conversions_today: Math.round(e.conversions_today),
      impressions_today: Math.round(e.impressions_today),
      clicks_today: Math.round(e.clicks_today),
    }));
  }

  async updateEntity(id: string, change: EntityChange) {
    const e = this.entities.find((x) => x.id === id);
    if (!e) return { ok: false, detail: `Ad set ${id} not found` };
    const parts: string[] = [];
    if (change.daily_budget !== undefined) {
      const before = e.daily_budget;
      e.daily_budget = round2(change.daily_budget);
      parts.push(`budget $${before} → $${e.daily_budget}`);
      // Like Meta, a large budget swing sends the ad set back into learning.
      if (before > 0 && Math.abs(e.daily_budget - before) / before > 0.2) {
        e.in_learning = true;
        e.learningHoursLeft = 24;
      }
    }
    if (change.status) {
      parts.push(`status ${e.status} → ${change.status}`);
      e.status = change.status;
    }
    this.pending.push(this.signalFor(e, 0, 0, 0, 0));
    return { ok: true, detail: `${e.name}: ${parts.join(", ")}` };
  }

  async listTools() {
    return SANDBOX_TOOLS;
  }

  async listPages(): Promise<MetaPage[]> {
    return [SANDBOX_PAGE];
  }

  /**
   * Meta Ads MCP tool calls, simulated. Arguments follow the Marketing API field names
   * (budgets in minor units, PAUSED/ACTIVE statuses) and are validated like Meta would.
   */
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    switch (name) {
      case "ads_get_ad_accounts":
        return { data: [{ id: this.accountId, name: this.accountName, currency: this.currency }] };
      case "ads_get_ad_account_pages":
        return { data: [SANDBOX_PAGE] };
      case "ads_get_ad_entities":
        return { data: await this.listEntities() };
      case "ads_create_campaign": {
        need(str(args.name), "name is required");
        need(OBJECTIVES.has(str(args.objective)), `objective must be one of ${[...OBJECTIVES].join(", ")}`);
        need(Array.isArray(args.special_ad_categories), "special_ad_categories is required (use [] for none)");
        const id = String(this.idSeq++);
        this.campaigns.set(id, { id, name: str(args.name), objective: str(args.objective), status: "paused", adsets: [] });
        return { id };
      }
      case "ads_create_ad_set": {
        const campaign = this.campaigns.get(str(args.campaign_id));
        need(campaign, `campaign ${str(args.campaign_id)} not found`);
        need(str(args.name), "name is required");
        const cents = Number(args.daily_budget);
        need(Number.isInteger(cents) && cents >= 100, "daily_budget must be an integer in minor units, at least 100");
        const targeting = args.targeting as { geo_locations?: { countries?: string[] }; age_min?: number; age_max?: number } | undefined;
        need(targeting?.geo_locations?.countries?.length, "targeting.geo_locations.countries is required");
        need(str(args.optimization_goal) && str(args.billing_event), "optimization_goal and billing_event are required");
        if (campaign!.objective === "OUTCOME_SALES") {
          need((args.promoted_object as { pixel_id?: string } | undefined)?.pixel_id, "Sales campaigns need promoted_object.pixel_id");
        }
        const id = String(this.idSeq++);
        const r = this.rand;
        const e: SimEntity = {
          id,
          name: str(args.name),
          campaign: campaign!.name,
          status: "paused",
          daily_budget: cents / 100,
          spend_today: 0,
          impressions_today: 0,
          clicks_today: 0,
          conversions_today: 0,
          revenue_today: 0,
          in_learning: true,
          learningHoursLeft: 24,
          spikeHoursLeft: 0,
          trueCpa: 20 + r() * 16,
          aov: 70,
          cpm: 9 + r() * 4,
          ctr: 0.01 + r() * 0.008,
        };
        this.entities.push(e);
        campaign!.adsets.push(id);
        this.pending.push(this.signalFor(e, 0, 0, 0, 0));
        return { id };
      }
      case "ads_create_creative": {
        const spec = args.object_story_spec as { page_id?: string; link_data?: { link?: string; message?: string } } | undefined;
        need(spec?.page_id === SANDBOX_PAGE.id, `object_story_spec.page_id must be a Page this account can use (${SANDBOX_PAGE.id})`);
        need(/^https?:\/\//.test(spec?.link_data?.link ?? ""), "object_story_spec.link_data.link must be an http(s) URL");
        need(spec?.link_data?.message, "object_story_spec.link_data.message (primary text) is required");
        const id = String(this.idSeq++);
        this.creatives.set(id, { id, name: str(args.name), page_id: spec!.page_id!, link: spec!.link_data!.link! });
        return { id };
      }
      case "ads_create_ad": {
        need(this.entities.some((e) => e.id === str(args.adset_id)), `ad set ${str(args.adset_id)} not found`);
        const creativeId = str((args.creative as { creative_id?: string } | undefined)?.creative_id);
        need(this.creatives.has(creativeId), `creative ${creativeId} not found`);
        const id = String(this.idSeq++);
        this.ads.set(id, { id, name: str(args.name), adset_id: str(args.adset_id), creative_id: creativeId, status: "paused" });
        return { id };
      }
      case "ads_activate_entity": {
        const id = str(args.entity_id);
        const campaign = this.campaigns.get(id);
        if (campaign) {
          campaign.status = "active";
          for (const a of campaign.adsets) await this.updateEntity(a, { status: "active" });
          for (const ad of this.ads.values()) if (campaign.adsets.includes(ad.adset_id)) ad.status = "active";
          return { id, status: "ACTIVE" };
        }
        if (this.entities.some((e) => e.id === id)) {
          await this.updateEntity(id, { status: "active" });
          return { id, status: "ACTIVE" };
        }
        const ad = this.ads.get(id);
        need(ad, `entity ${id} not found`);
        ad!.status = "active";
        return { id, status: "ACTIVE" };
      }
      case "ads_update_entity": {
        const change: EntityChange = {};
        if (args.daily_budget !== undefined) change.daily_budget = Number(args.daily_budget) / 100;
        if (args.status === "PAUSED") change.status = "paused";
        if (args.status === "ACTIVE") change.status = "active";
        const r = await this.updateEntity(str(args.entity_id), change);
        need(r.ok, r.detail);
        return { id: str(args.entity_id), success: true };
      }
      default:
        throw new SandboxToolError(`Unknown tool ${name}`);
    }
  }

  async collectSignals(): Promise<SignalOut[]> {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  /** Advance the simulated clock by whole hours. */
  tick(hours = 1) {
    for (let h = 0; h < hours; h++) {
      this.hour++;
      this.simTime += 3600;
      if (this.hour % 24 === 0) {
        for (const e of this.entities) {
          e.spend_today = e.impressions_today = e.clicks_today = e.conversions_today = e.revenue_today = 0;
        }
      }
      for (const e of this.entities) {
        if (e.status !== "active") {
          this.pending.push(this.signalFor(e, 0, 0, 0, 0));
          continue;
        }
        const pacing = 0.85 + this.rand() * 0.3;
        const spike = e.spikeHoursLeft > 0 ? 6.5 : 1;
        if (e.spikeHoursLeft > 0) e.spikeHoursLeft--;
        const spend = (e.daily_budget / 24) * pacing * spike;
        const impressions = (spend / e.cpm) * 1000;
        const clicks = impressions * e.ctr * (0.9 + this.rand() * 0.2);
        // During a spike the extra spend converts badly.
        const efficiency = spike > 1 ? 0.25 : 1;
        const conversions = (spend / e.trueCpa) * (0.75 + this.rand() * 0.5) * efficiency;
        e.spend_today += spend;
        e.impressions_today += impressions;
        e.clicks_today += clicks;
        e.conversions_today += conversions;
        e.revenue_today += conversions * e.aov;
        if (e.in_learning) {
          e.learningHoursLeft--;
          if (e.learningHoursLeft <= 0) e.in_learning = false;
        }
        this.pending.push(this.signalFor(e, spend, impressions, clicks, conversions));
      }
    }
  }

  /** Make one active ad set's spend jump for the next couple of hours. */
  injectSpike(id?: string): string {
    const target =
      this.entities.find((e) => e.id === id) ??
      this.entities.filter((e) => e.status === "active" && !e.in_learning).sort((a, b) => b.daily_budget - a.daily_budget)[0];
    if (!target) return "";
    target.spikeHoursLeft = 2;
    return target.id;
  }

  private signalFor(e: SimEntity, spend: number, impressions: number, clicks: number, conversions: number): SignalOut {
    return {
      account_id: this.accountId,
      entity_id: e.id,
      // No ts: the engine stamps ingest time, so simulated hours never land in the future.
      spend: round2(spend),
      impressions: Math.round(impressions),
      clicks: Math.round(clicks),
      conversions: round2(conversions),
      daily_budget: e.daily_budget,
      in_learning: e.in_learning,
    };
  }
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
