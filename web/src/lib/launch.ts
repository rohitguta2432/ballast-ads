import "server-only";

import { generateText } from "ai";
import { z } from "zod";

import { resolveModel } from "./agent/model";
import { engine } from "./engine";
import { saveLaunches } from "./launch-store";
import { extractId, minorUnitFactor } from "./meta/client";
import { getState, withAccountLock } from "./state";
import type { AdDraft, CallToAction, Launch, LaunchBrief, LaunchStep, Objective, ProposalIn } from "./types";

export const CTAS: CallToAction[] = ["SHOP_NOW", "LEARN_MORE", "SIGN_UP", "ORDER_NOW", "GET_OFFER", "BOOK_NOW"];

const OPTIMIZATION: Record<Objective, string> = {
  OUTCOME_TRAFFIC: "LINK_CLICKS",
  OUTCOME_AWARENESS: "REACH",
  OUTCOME_SALES: "OFFSITE_CONVERSIONS",
};

const OBJECTIVE_LABEL: Record<Objective, string> = {
  OUTCOME_TRAFFIC: "Traffic",
  OUTCOME_AWARENESS: "Awareness",
  OUTCOME_SALES: "Sales",
};

type BallastState = ReturnType<typeof getState>;

/** Save the launches of the state an operation started with, even if the connection changed since. */
function persist(s: BallastState) {
  saveLaunches(s.client.accountId, s.launches);
}

// ---------------------------------------------------------------- AI drafting

const DraftSchema = z.object({
  primary_text: z.string().min(1),
  headline: z.string().min(1),
  description: z.string().default(""),
  call_to_action: z.enum(CTAS as [CallToAction, ...CallToAction[]]).catch("LEARN_MORE"),
});

/** Shorten to Meta's limits at a word boundary, without an ellipsis. */
const clip = (s: string, n: number) => {
  if (s.length <= n) return s;
  const cut = s.slice(0, n + 1);
  const space = cut.lastIndexOf(" ");
  return (space > n * 0.5 ? cut.slice(0, space) : s.slice(0, n)).replace(/[\s,;:–-]+$/, "");
};

function tidy(d: AdDraft): AdDraft {
  return {
    primary_text: clip(d.primary_text.trim(), 300),
    headline: clip(d.headline.trim(), 40),
    description: clip(d.description.trim(), 30),
    call_to_action: d.call_to_action,
  };
}

/** Every balanced JSON array or object in the text, outermost first (brackets inside strings are ignored). */
function jsonCandidates(text: string): unknown[] {
  const out: unknown[] = [];
  for (let start = 0; start < text.length; start++) {
    const open = text[start];
    if (open !== "[" && open !== "{") continue;
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (ch === "\\") i++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            out.push(JSON.parse(text.slice(start, i + 1)));
            start = i;
          } catch {
            /* not JSON, keep scanning */
          }
          break;
        }
      }
    }
  }
  return out;
}

function parseDrafts(text: string): AdDraft[] {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  for (const c of jsonCandidates(clean)) {
    // Accept a bare array, or an object wrapping one (e.g. {"variants": [...]}).
    const arr = Array.isArray(c) ? c : c && typeof c === "object" ? Object.values(c).find(Array.isArray) : null;
    if (!Array.isArray(arr)) continue;
    const drafts = arr
      .map((x) => DraftSchema.safeParse(x))
      .filter((r) => r.success)
      .map((r) => tidy(r.data as AdDraft));
    if (drafts.length > 0) return drafts;
  }
  return [];
}

function templateDrafts(b: LaunchBrief): AdDraft[] {
  const cta: CallToAction = b.objective === "OUTCOME_SALES" ? "SHOP_NOW" : "LEARN_MORE";
  const about = b.about.trim() || b.product;
  const drafts: AdDraft[] = [
    { primary_text: `${about}`, headline: b.product, description: "", call_to_action: cta },
    { primary_text: `Meet ${b.product}. ${about}`, headline: `Try ${b.product}`, description: "", call_to_action: cta },
    { primary_text: `${b.product}: ${about} See what's new.`, headline: `Discover ${b.product}`, description: "", call_to_action: "LEARN_MORE" },
  ];
  return drafts.map(tidy);
}

export async function draftAds(brief: LaunchBrief): Promise<{ drafts: AdDraft[]; model: string | null; note?: string }> {
  const resolved = await resolveModel();
  let note: string | undefined;
  if (resolved) {
    // Copywriting doesn't need a reasoning pass; on local Qwen it can eat the whole reply.
    const providerOptions = resolved.status.provider === "ollama" ? { ollama: { reasoning_effort: "none" } } : undefined;
    try {
      const prompt = `Product: ${brief.product}
Website: ${brief.url}
What it is and why people buy it: ${brief.about}
Campaign goal: ${OBJECTIVE_LABEL[brief.objective]}
Audience: people aged ${brief.age_min}-${brief.age_max} in ${brief.countries.join(", ")}`;
      const { text } = await generateText({
        model: resolved.model,
        providerOptions,
        instructions: `You write Meta (Facebook and Instagram) feed ads for small businesses.
Write exactly 3 different ad variants as a JSON array, and nothing else.
Each item: {"primary_text": string (max 125 characters, plain sentences), "headline": string (max 40), "description": string (max 30), "call_to_action": one of ${CTAS.join(", ")}}.
Rules: write only about the product named in the brief, and name it or its category in every headline or primary text;
only claim what the brief says; no prices, discounts or guarantees unless given; no ALL CAPS; at most one emoji per variant;
never address personal attributes (health, finances, religion, age, etc.) as Meta's ad policy forbids it.`,
        prompt,
        temperature: 0.7,
        abortSignal: AbortSignal.timeout(150_000),
      });
      let drafts = parseDrafts(text);
      if (drafts.length === 0) {
        console.warn("[ballast] unreadable draft reply, retrying:", text.slice(0, 400));
        const retry = await generateText({
          model: resolved.model,
          providerOptions,
          instructions: `Write 3 Meta feed ad variants for the product below, using only facts from it.
Reply with only a JSON array of 3 objects with keys primary_text, headline, description, call_to_action (one of ${CTAS.join(", ")}). No prose, no markdown.`,
          prompt,
          temperature: 0.4,
          abortSignal: AbortSignal.timeout(90_000),
        });
        drafts = parseDrafts(retry.text);
      }
      if (drafts.length > 0) return { drafts: drafts.slice(0, 3), model: resolved.status.model };
      note = "The AI reply couldn't be read, so these are templates.";
    } catch (err) {
      note = `AI drafting failed (${err instanceof Error ? err.message : String(err)}), so these are templates.`;
    }
  } else {
    note = "No AI model available, so these are templates. Run Ollama or set AI_GATEWAY_API_KEY.";
  }
  return { drafts: templateDrafts(brief), model: null, note };
}

// ---------------------------------------------------------------- creating objects on Meta

/**
 * The four Meta Ads MCP calls that make a campaign, all created PAUSED (no spend).
 * Argument names follow the Marketing API; budgets are in minor units.
 */
function plan(accountId: string, currency: string, b: LaunchBrief, d: AdDraft) {
  const label = OBJECTIVE_LABEL[b.objective];
  const audience = `${b.countries.join("/")} ${b.age_min}–${b.age_max}`;
  return {
    campaign: {
      tool: "ads_create_campaign",
      label: "Campaign",
      idKey: "campaign_id",
      args: {
        ad_account_id: accountId,
        name: `${b.product} · ${label} · Ballast`,
        objective: b.objective,
        status: "PAUSED",
        special_ad_categories: [],
        buying_type: "AUCTION",
      },
    },
    adset: (campaignId: string) => ({
      tool: "ads_create_ad_set",
      label: "Ad set",
      idKey: "adset_id",
      args: {
        ad_account_id: accountId,
        campaign_id: campaignId,
        name: `${b.product} · ${audience}`,
        daily_budget: Math.round(b.daily_budget * minorUnitFactor(currency)),
        billing_event: "IMPRESSIONS",
        optimization_goal: OPTIMIZATION[b.objective],
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        targeting: { geo_locations: { countries: b.countries }, age_min: b.age_min, age_max: b.age_max },
        status: "PAUSED",
        ...(b.objective === "OUTCOME_SALES" && b.pixel_id ? { promoted_object: { pixel_id: b.pixel_id, custom_event_type: "PURCHASE" } } : {}),
      },
    }),
    creative: {
      tool: "ads_create_creative",
      label: "Creative",
      idKey: "creative_id",
      args: {
        ad_account_id: accountId,
        name: `${b.product} · ${d.headline}`,
        object_story_spec: {
          page_id: b.page_id,
          link_data: {
            link: b.url,
            message: d.primary_text,
            name: d.headline,
            ...(d.description ? { description: d.description } : {}),
            ...(b.image_url ? { picture: b.image_url } : {}),
            call_to_action: { type: d.call_to_action, value: { link: b.url } },
          },
        },
      },
    },
    ad: (adsetId: string, creativeId: string) => ({
      tool: "ads_create_ad",
      label: "Ad",
      idKey: "ad_id",
      args: { ad_account_id: accountId, name: `${b.product} · ad 1`, adset_id: adsetId, creative: { creative_id: creativeId }, status: "PAUSED" },
    }),
  };
}

async function runStep(
  s: BallastState,
  launch: Launch,
  step: { tool: string; label: string; idKey: string; args: Record<string, unknown> },
): Promise<string | null> {
  const rec: LaunchStep = { tool: step.tool, label: step.label, ok: false };
  launch.steps.push(rec);
  try {
    const id = extractId(await s.client.callTool(step.tool, step.args), step.idKey);
    if (!id) throw new Error("Meta did not return an id");
    rec.ok = true;
    rec.id = id;
    return id;
  } catch (err) {
    rec.error = err instanceof Error ? err.message : String(err);
    return null;
  }
}

/** Create campaign → ad set → creative → ad. Caller holds the account lock and has an allowed or approved decision. */
async function createObjects(s: BallastState, launch: Launch, proposalId: number | null, actor: string) {
  const accountId = s.client.accountId;
  const p = plan(accountId, s.client.currency, launch.brief, launch.draft);
  launch.steps = [];

  launch.campaign_id = (await runStep(s, launch, p.campaign)) ?? undefined;
  if (launch.campaign_id) launch.adset_id = (await runStep(s, launch, p.adset(launch.campaign_id))) ?? undefined;

  // Tell the engine how the reserved budget ended up: on the real ad set, or released.
  // If the engine can't be told, stop here: the ad set (if any) exists but stays paused.
  try {
    await engine.executed({
    proposal_id: proposalId,
    account_id: accountId,
    entity_id: launch.adset_id ?? `new:launch:${launch.id}`,
    kind: "create",
    new_budget: launch.adset_id ? launch.brief.daily_budget : undefined,
    ok: Boolean(launch.adset_id),
    detail: launch.adset_id
      ? `Created paused campaign ${launch.campaign_id} and ad set ${launch.adset_id} for ${launch.brief.product}`
      : `Launch for ${launch.brief.product} failed: ${launch.steps.find((x) => !x.ok)?.error ?? "unknown error"}`,
    actor,
    });
  } catch (err) {
    launch.steps.push({ tool: "engine", label: "Record", ok: false, error: `Engine unreachable: ${err instanceof Error ? err.message : err}` });
    launch.status = "failed";
    return;
  }

  if (launch.adset_id) {
    launch.creative_id = (await runStep(s, launch, p.creative)) ?? undefined;
    if (launch.creative_id) launch.ad_id = (await runStep(s, launch, p.ad(launch.adset_id, launch.creative_id))) ?? undefined;
  }
  launch.status = launch.ad_id ? "created" : "failed";
}

export function findLaunch(id: string) {
  return getState().launches.find((l) => l.id === id);
}

/** Ask the guardrails whether this campaign may be created, then create it (paused) if allowed. */
export async function proposeLaunch(brief: LaunchBrief, draft: AdDraft): Promise<Launch> {
  const s = getState();
  const accountId = s.client.accountId;
  const launch: Launch = {
    id: `launch_${crypto.randomUUID()}`,
    created_at: Math.floor(Date.now() / 1000),
    brief,
    draft,
    status: "needs_approval",
    reasons: [],
    steps: [],
  };
  return withAccountLock(accountId, async () => {
    s.launches.unshift(launch);
    const proposal: ProposalIn = {
      account_id: accountId,
      entity_id: `new:launch:${launch.id}`,
      entity_name: `${brief.product} (new ${OBJECTIVE_LABEL[brief.objective].toLowerCase()} campaign)`,
      kind: "create",
      new_budget: brief.daily_budget,
      rationale: `Create a paused ${OBJECTIVE_LABEL[brief.objective]} campaign for ${brief.product}: ${s.client.currency} ${brief.daily_budget}/day, ${brief.countries.join(", ")}, ages ${brief.age_min}–${brief.age_max}.`,
      source: "launch",
      payload: { type: "launch", launch_id: launch.id },
    };
    const [d] = await engine.decide([proposal], true, "you");
    launch.reasons = d.reasons;
    if (d.verdict === "allow") {
      await createObjects(s, launch, d.proposal_id, "you");
    } else if (d.verdict === "needs_approval") {
      launch.status = "needs_approval";
      launch.approval_id = d.approval_id;
    } else {
      launch.status = "blocked";
    }
    persist(s);
    return launch;
  });
}

/** Called by the approvals route after a human approved creating this launch. Caller holds the lock. */
export async function createApprovedLaunch(launch: Launch, approvalId: number) {
  const s = getState();
  await createObjects(s, launch, approvalId, "you");
  launch.approval_id = null;
  persist(s);
}

/** Turning a campaign on starts spend, so it always goes through the guardrails. */
export async function proposeActivation(launchId: string): Promise<Launch> {
  const s = getState();
  const launch = findLaunch(launchId);
  if (!launch) throw new Error(`Launch ${launchId} not found.`);
  const campaignId = launch.campaign_id;
  return withAccountLock(s.client.accountId, async () => {
    // Checked inside the lock, so a concurrent approval can't be overtaken.
    if (!campaignId || !launch.ad_id || (launch.status !== "created" && launch.status !== "activation_blocked")) {
      throw new Error("Only a fully created, paused campaign can be turned on.");
    }
    const proposal: ProposalIn = {
      account_id: s.client.accountId,
      entity_id: campaignId,
      entity_name: `${launch.brief.product} campaign`,
      kind: "activate",
      rationale: `Turn on ${launch.brief.product}: starts spending up to ${s.client.currency} ${launch.brief.daily_budget}/day.`,
      source: "launch",
      payload: { type: "tool", tool: "ads_activate_entity", args: { entity_id: campaignId }, launch_id: launch.id },
    };
    const [d] = await engine.decide([proposal], true, "you");
    launch.reasons = d.reasons;
    if (d.verdict === "allow") {
      try {
        await s.client.callTool("ads_activate_entity", { entity_id: campaignId });
        await engine.executed({ proposal_id: d.proposal_id, account_id: s.client.accountId, entity_id: campaignId, kind: "activate", ok: true, detail: `${launch.brief.product} campaign turned on`, actor: "you" });
        launch.status = "active";
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await engine.executed({ proposal_id: d.proposal_id, account_id: s.client.accountId, entity_id: campaignId, kind: "activate", ok: false, detail: `Turning on failed: ${msg}`, actor: "you" });
        throw err;
      }
    } else if (d.verdict === "needs_approval") {
      launch.status = "activation_pending";
      launch.approval_id = d.approval_id;
    } else {
      launch.status = "activation_blocked";
    }
    persist(s);
    return launch;
  });
}

/** Mark a launch active after its activation was approved and executed. */
export function markActivated(launchId: string) {
  const launch = findLaunch(launchId);
  if (!launch) return;
  launch.status = "active";
  launch.approval_id = null;
  persist(getState());
}

export function markRejected(launchId: string) {
  const launch = findLaunch(launchId);
  if (!launch) return;
  launch.status = launch.campaign_id ? "created" : "blocked";
  launch.approval_id = null;
  launch.reasons = [{ code: "rejected", message: "You rejected this." }];
  persist(getState());
}
