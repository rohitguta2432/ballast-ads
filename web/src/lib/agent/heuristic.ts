import type { EntityRow, Goals } from "../types";

export interface PlannedChange {
  entity_id: string;
  kind: "set_budget" | "set_status";
  new_budget?: number;
  new_status?: "active" | "paused";
  rationale: string;
}

const round = (n: number) => Math.round(n);

/**
 * Deterministic planner: the fallback when no AI model is available, and a
 * baseline to compare the AI against. It only proposes; guardrails decide.
 */
export function planWithRules(rows: EntityRow[], goals: Goals): PlannedChange[] {
  const out: PlannedChange[] = [];
  for (const r of rows) {
    if (r.status !== "active") continue;

    if (r.anomalous) {
      out.push({
        entity_id: r.id,
        kind: "set_status",
        new_status: "paused",
        rationale: `Spend is spiking (z=${r.z.toFixed(1)}) without matching conversions. Pause until it settles.`,
      });
      continue;
    }

    const spentEnough = r.spend_today >= Math.min(40, r.daily_budget * 0.3);
    if (!spentEnough) continue;

    if (r.cpa !== null && r.cpa > goals.target_cpa * 1.5) {
      out.push({
        entity_id: r.id,
        kind: "set_budget",
        new_budget: round(r.daily_budget * 0.8),
        rationale: `CPA $${r.cpa.toFixed(0)} is well above the $${goals.target_cpa} target. Cut budget 20%.`,
      });
      continue;
    }

    if (r.roas !== null && r.roas > goals.target_roas * 1.4) {
      const step = r.roas > goals.target_roas * 2 ? 0.25 : 0.12;
      out.push({
        entity_id: r.id,
        kind: "set_budget",
        new_budget: round(r.daily_budget * (1 + step)),
        rationale: `ROAS ${r.roas.toFixed(1)}x beats the ${goals.target_roas}x target. Raise budget ${Math.round(step * 100)}%.`,
      });
    }
  }
  return out;
}
