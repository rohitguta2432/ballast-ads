import type { AdEntity, Goals, SignalOut } from "../types";
import type { EntityChange, MetaAdsClient } from "./client";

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
