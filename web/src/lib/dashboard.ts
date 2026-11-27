import "server-only";

import { aiStatus } from "./agent/model";
import { ENGINE_URL, EngineOfflineError, engine } from "./engine";
import { saveLaunches } from "./launch-store";
import { ensureSeeded, flushSignals, getState, loadRows, withAccountLock } from "./state";
import type { DashboardState, Launch, OfflineState } from "./types";

/**
 * A launch waiting on an approval the engine no longer has (resolved elsewhere, or the engine
 * restarted and its in-memory queue is gone) falls back to a state the user can act on again.
 */
function reconcileLaunches(accountId: string, launches: Launch[], pendingIds: Set<number>) {
  let changed = false;
  for (const l of launches) {
    if (!l.approval_id || pendingIds.has(l.approval_id)) continue;
    if (l.status === "activation_pending") l.status = "created";
    else if (l.status === "needs_approval") l.status = "blocked";
    else continue;
    l.approval_id = null;
    l.reasons = [{ code: "approval_gone", message: "That approval is no longer pending. Try again." }];
    changed = true;
  }
  if (changed) saveLaunches(accountId, launches);
}

export async function buildDashboard(): Promise<DashboardState | OfflineState> {
  const s = getState();
  try {
    await ensureSeeded(s);
    if (s.client.mode === "sandbox") await flushSignals(s);
    const accountId = s.client.accountId;
    const [{ rows, policy }, approvals, audit, verify, stats, ai] = await Promise.all([
      loadRows(s),
      engine.approvals(accountId),
      engine.audit(accountId, 40),
      engine.verify(),
      engine.stats(),
      aiStatus(),
    ]);
    // Under the account lock with a fresh read, so an approval being executed right now isn't mistaken for a lost one.
    await withAccountLock(accountId, async () => {
      const pending = await engine.approvals(accountId);
      reconcileLaunches(accountId, s.launches, new Set(pending.map((a) => a.id)));
    });
    const totals = rows.reduce(
      (t, r) => ({
        // Paused ad sets count too, so turning one back on can never break the cap.
        daily_budget: t.daily_budget + r.daily_budget,
        spend_today: t.spend_today + r.spend_today,
        conversions_today: t.conversions_today + r.conversions_today,
        revenue_today: t.revenue_today + r.revenue_today,
      }),
      { daily_budget: 0, spend_today: 0, conversions_today: 0, revenue_today: 0 },
    );
    return {
      engineOnline: true,
      account: {
        id: accountId,
        name: s.client.accountName,
        mode: s.client.mode,
        currency: s.client.currency,
        sim_time: s.client.simTime,
        goals: s.client.goals,
      },
      entities: rows,
      totals,
      policy,
      approvals,
      audit,
      verify,
      stats,
      ai,
      lastRun: s.lastRun,
      launches: s.launches,
      connection: s.connection,
    };
  } catch (err) {
    if (err instanceof EngineOfflineError) {
      return { engineOnline: false, engineUrl: ENGINE_URL, error: err.message };
    }
    throw err;
  }
}
