import "server-only";

import { activeConnection, tokenHint } from "./connection";
import { engine } from "./engine";
import { loadLaunches } from "./launch-store";
import type { MetaAdsClient } from "./meta/client";
import { LiveMetaClient } from "./meta/live";
import { SandboxAccount } from "./meta/sandbox";
import type { ConnectionInfo, EntityRow, Launch, Policy, RunReport } from "./types";

interface BallastState {
  client: MetaAdsClient;
  seeded: boolean;
  seeding: Promise<void> | null;
  running: boolean;
  lastRun: RunReport | null;
  launches: Launch[];
  connection: ConnectionInfo;
}

const g = globalThis as unknown as { __ballast?: BallastState; __ballastLocks?: Map<string, Promise<unknown>> };

/**
 * Run `fn` with the account's write lock held: decide → write to Meta → record happens
 * one change at a time, whether it comes from an autopilot run or a human approval.
 */
export function withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const locks = (g.__ballastLocks ??= new Map());
  const prev = locks.get(accountId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    accountId,
    next.catch(() => undefined),
  );
  return next;
}

export function getState(): BallastState {
  if (!g.__ballast) {
    const live = activeConnection();
    const client: MetaAdsClient = live
      ? new LiveMetaClient(live.connection.token, live.connection.ad_account_id, {
          accountName: live.connection.account_name,
          currency: live.connection.currency,
          goals: live.connection.goals,
        })
      : new SandboxAccount();
    const connection: ConnectionInfo = {
      mode: client.mode,
      source: live?.source ?? null,
      account_id: client.accountId,
      account_name: client.accountName,
      currency: client.currency,
      token_hint: live ? tokenHint(live.connection.token) : null,
      goals: client.goals,
    };
    g.__ballast = { client, seeded: false, seeding: null, running: false, lastRun: null, launches: loadLaunches(client.accountId), connection };
  }
  return g.__ballast;
}

/** Drop the current client so the next request picks up a new connection. */
export function resetState() {
  g.__ballast = undefined;
}

export function sandbox(): SandboxAccount | null {
  const c = getState().client;
  return c instanceof SandboxAccount ? c : null;
}

/** Guardrails the sandbox starts with: tight enough that the demo shows every verdict. */
export const SANDBOX_POLICY: Omit<Policy, "account_id"> = {
  mode: "autopilot",
  daily_spend_cap: 1150,
  max_budget_change_pct: 30,
  auto_approve_change_pct: 15,
  max_entity_daily_budget: 400,
  learning_lock: true,
  min_hours_between_edits: 24,
  allow_activation: false,
  allowed_actions: ["set_budget", "set_status", "edit_targeting", "edit_creative", "create", "activate"],
};

export async function flushSignals(s = getState()) {
  const signals = await s.client.collectSignals();
  for (let i = 0; i < signals.length; i += 5000) {
    await engine.signals(signals.slice(i, i + 5000));
  }
}

/** Seed the engine once per process (and again if the engine restarted). Concurrent callers share one run. */
export async function ensureSeeded(s = getState()) {
  if (s.seeded && !s.seeding) {
    // The engine keeps state in memory; if it restarted it has no entities and needs seeding again.
    const stats = await engine.stats();
    if (stats.entities > 0) return;
    s.seeded = false;
  }
  s.seeding ??= seed(s).finally(() => {
    s.seeding = null;
  });
  return s.seeding;
}

async function seed(s: BallastState) {
  const entities = await s.client.listEntities();
  await engine.signals(
    entities.map((e) => ({
      account_id: s.client.accountId,
      entity_id: e.id,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      daily_budget: e.daily_budget,
      in_learning: e.in_learning,
    })),
  );
  await flushSignals(s);
  if (s.client.mode === "sandbox") {
    const current = await engine.getPolicy(s.client.accountId);
    // Only install demo guardrails if the account still has engine defaults.
    if (current.daily_spend_cap === 2000 && current.max_entity_daily_budget === 500) {
      await engine.putPolicy(s.client.accountId, { ...SANDBOX_POLICY, account_id: s.client.accountId }, "sandbox");
      // History: the cart-abandoner ad set had its budget changed earlier today, so it is cooling down.
      await engine.executed({
        account_id: s.client.accountId,
        entity_id: "23851005",
        kind: "set_budget",
        new_budget: 80,
        ok: true,
        detail: "Cart abandoners · 14 days: budget set to $80 earlier today (sandbox history)",
        actor: "sandbox",
      });
    }
  }
  s.seeded = true;
}

export async function loadRows(s = getState()): Promise<{ rows: EntityRow[]; policy: Policy }> {
  const [entities, eng, policy] = await Promise.all([
    s.client.listEntities(),
    engine.entities(s.client.accountId),
    engine.getPolicy(s.client.accountId),
  ]);
  const byId = new Map(eng.entities.map((e) => [e.entity_id, e]));
  const now = Math.floor(Date.now() / 1000);
  const rows: EntityRow[] = entities.map((e) => {
    const x = byId.get(e.id);
    const last = x?.last_edit_ts ?? 0;
    return {
      ...e,
      cpa: e.conversions_today > 0 ? e.spend_today / e.conversions_today : null,
      roas: e.spend_today > 0 ? e.revenue_today / e.spend_today : null,
      ctr: e.impressions_today > 0 ? e.clicks_today / e.impressions_today : null,
      anomalous: x?.anomalous ?? false,
      z: x?.last_z ?? 0,
      last_edit_ts: last,
      cooldown: last > 0 && now - last < policy.min_hours_between_edits * 3600,
    };
  });
  return { rows, policy };
}
