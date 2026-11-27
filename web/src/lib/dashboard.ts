import "server-only";

import { aiStatus } from "./agent/model";
import { ENGINE_URL, EngineOfflineError, engine } from "./engine";
import { ensureSeeded, flushSignals, getState, loadRows } from "./state";
import type { DashboardState, OfflineState } from "./types";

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
    };
  } catch (err) {
    if (err instanceof EngineOfflineError) {
      return { engineOnline: false, engineUrl: ENGINE_URL, error: err.message };
    }
    throw err;
  }
}
