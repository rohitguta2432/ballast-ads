import "server-only";

import { generateText, isStepCount, tool } from "ai";
import { z } from "zod";

import { engine } from "../engine";
import { ensureSeeded, flushSignals, getState, loadRows, withAccountLock } from "../state";
import type { EntityRow, ProposalIn, RunReport, RunStep } from "../types";
import { planWithRules, type PlannedChange } from "./heuristic";
import { resolveModel } from "./model";

const MAX_PROPOSALS = 8;

const INSTRUCTIONS = `You are Ballast, a careful media buyer running Meta ad sets for a small business.
You get a snapshot of every ad set with today's spend, CPA, ROAS and flags.

Goal: hit the CPA and ROAS targets without wasting money.
- Raise budgets only on ad sets that beat the ROAS target clearly. Prefer steps of 10-25%.
- Cut budget about 20% on ad sets whose CPA is far above target.
- Pause ad sets flagged anomalous (spend spiking without conversions).
- Leave ad sets alone when they are near target, have spent too little to judge, are in learning, or are cooling down.
- Never reactivate paused ad sets unless clearly justified.

Call propose_change once per change, with a short plain-English rationale that cites the numbers.
In rationales and the summary, refer to ad sets by their name, never by their numeric id. No markdown.
Every proposal goes through guardrails. The tool result tells you whether it ran, waits for a human, or was blocked, and why.
If a change is blocked for being too large, you may propose one smaller step instead. Do not retry anything else.
When you are done, reply with a two-sentence summary of what you changed and what you left alone.`;

function snapshotFor(rows: EntityRow[]) {
  return rows.map((r) => ({
    id: r.id,
    name: `${r.campaign} · ${r.name}`,
    status: r.status,
    daily_budget: r.daily_budget,
    spend_today: Math.round(r.spend_today),
    conversions_today: Math.round(r.conversions_today),
    cpa: r.cpa === null ? null : Math.round(r.cpa * 10) / 10,
    roas: r.roas === null ? null : Math.round(r.roas * 100) / 100,
    in_learning: r.in_learning,
    anomalous: r.anomalous,
    cooling_down: r.cooldown,
  }));
}

export async function runAutopilot(): Promise<RunReport> {
  const s = getState();
  if (s.running) throw new Error("A run is already in progress.");
  s.running = true;
  const started_at = Date.now();
  try {
    await ensureSeeded(s);
    await flushSignals(s);
    const { rows } = await loadRows(s);
    const accountId = s.client.accountId;
    const goals = s.client.goals;
    const steps: RunStep[] = [];

    const propose = (c: PlannedChange, source: string) => withAccountLock(accountId, () => proposeLocked(c, source));

    const proposeLocked = async (c: PlannedChange, source: string): Promise<RunStep> => {
      const row = rows.find((r) => r.id === c.entity_id);
      const base = {
        entity_id: c.entity_id,
        entity_name: row ? `${row.campaign} · ${row.name}` : c.entity_id,
        kind: c.kind,
        rationale: c.rationale,
      };
      const invalid = (error: string): RunStep => {
        const step: RunStep = { ...base, verdict: "deny", reasons: [{ code: "invalid_proposal", message: error }], executed: false, approval_id: null, error };
        steps.push(step);
        return step;
      };
      if (!row) return invalid(`No ad set with id ${c.entity_id}.`);
      if (c.kind === "set_budget" && !(typeof c.new_budget === "number" && Number.isFinite(c.new_budget))) {
        return invalid("set_budget needs new_budget.");
      }
      if (c.kind === "set_status" && !c.new_status) return invalid("set_status needs new_status.");

      const proposal: ProposalIn = {
        account_id: accountId,
        entity_id: row.id,
        entity_name: base.entity_name,
        kind: c.kind,
        current_budget: row.daily_budget,
        new_budget: c.kind === "set_budget" ? Math.round(c.new_budget! * 100) / 100 : undefined,
        new_status: c.kind === "set_status" ? c.new_status : undefined,
        rationale: c.rationale,
        source,
      };
      const [d] = await engine.decide([proposal], true, source);
      const step: RunStep = {
        ...base,
        current_budget: row.daily_budget,
        new_budget: proposal.new_budget,
        new_status: proposal.new_status,
        verdict: d.verdict,
        reasons: d.reasons,
        executed: false,
        approval_id: d.approval_id,
      };
      if (d.verdict === "allow") {
        try {
          const r = await s.client.updateEntity(row.id, { daily_budget: proposal.new_budget, status: proposal.new_status });
          await engine.executed({
            proposal_id: d.proposal_id,
            account_id: accountId,
            entity_id: row.id,
            kind: c.kind,
            new_budget: proposal.new_budget,
            new_status: proposal.new_status,
            ok: r.ok,
            detail: r.detail,
            actor: source,
          });
          step.executed = r.ok;
          if (!r.ok) step.error = r.detail;
          if (r.ok && proposal.new_budget !== undefined) row.daily_budget = proposal.new_budget;
          if (r.ok && proposal.new_status) row.status = proposal.new_status;
        } catch (err) {
          step.error = err instanceof Error ? err.message : String(err);
          // Record the failure so the engine rolls back the budget it reserved for this change.
          await engine
            .executed({
              proposal_id: d.proposal_id,
              account_id: accountId,
              entity_id: row.id,
              kind: c.kind,
              new_budget: proposal.new_budget,
              new_status: proposal.new_status,
              ok: false,
              detail: `Meta write failed: ${step.error}`,
              actor: source,
            })
            .catch(() => undefined);
        }
      }
      steps.push(step);
      return step;
    };

    let planner: RunReport["planner"] = "rules";
    let model: string | null = null;
    let summary = "";
    let fallback_reason: string | undefined;

    const resolved = await resolveModel();
    if (resolved) {
      model = resolved.status.model;
      const source = `llm:${resolved.status.model}`;
      try {
        const result = await generateText({
          model: resolved.model,
          instructions: INSTRUCTIONS,
          prompt: `Targets: CPA $${goals.target_cpa}, ROAS ${goals.target_roas}x. Currency ${s.client.currency}.
Ad sets right now:
${JSON.stringify(snapshotFor(rows), null, 1)}

Review every ad set and propose the changes you would make.`,
          tools: {
            propose_change: tool({
              description: "Propose one change to an ad set. Guardrails decide if it runs.",
              inputSchema: z.object({
                entity_id: z.string().describe("Ad set id from the snapshot"),
                kind: z.enum(["set_budget", "set_status"]),
                new_budget: z.number().optional().describe("New daily budget in account currency, for set_budget"),
                new_status: z.enum(["active", "paused"]).optional().describe("For set_status"),
                rationale: z.string().describe("One sentence citing the numbers"),
              }),
              // Parallel tool calls are serialised by the account lock, so the limit and
              // duplicate checks below always see every earlier proposal.
              execute: (input) =>
                withAccountLock(accountId, async () => {
                  if (steps.length >= MAX_PROPOSALS) return { error: "Proposal limit reached for this run. Stop and summarise." };
                  // Small models sometimes repeat a call; the same change is only judged once per run.
                  const dup = steps.find(
                    (x) =>
                      x.entity_id === input.entity_id &&
                      x.kind === input.kind &&
                      (input.kind === "set_status" ? x.new_status === input.new_status : x.verdict !== "deny"),
                  );
                  if (dup) return { note: "Already proposed in this run; not repeated.", verdict: dup.verdict };
                  const step = await proposeLocked(input, source);
                  return {
                    verdict: step.verdict === "allow" ? "ran" : step.verdict === "needs_approval" ? "waiting for human approval" : "blocked",
                    executed: step.executed,
                    reasons: step.reasons.map((r) => r.message),
                  };
                }),
            }),
          },
          stopWhen: isStepCount(12),
          temperature: 0.2,
          abortSignal: AbortSignal.timeout(180_000),
        });
        planner = "llm";
        summary = result.text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      } catch (err) {
        fallback_reason = `AI planner failed (${err instanceof Error ? err.message : String(err)}); used rules instead.`;
        if (steps.length > 0) planner = "llm";
      }
    } else {
      fallback_reason = "No AI model available (set AI_GATEWAY_API_KEY or run Ollama); used rules planner.";
    }

    if (planner === "rules") {
      for (const c of planWithRules(rows, goals).slice(0, MAX_PROPOSALS)) await propose(c, "rules");
    }

    if (!summary) {
      const ran = steps.filter((x) => x.verdict === "allow" && x.executed).length;
      const held = steps.filter((x) => x.verdict === "needs_approval").length;
      const blocked = steps.filter((x) => x.verdict === "deny").length;
      summary =
        steps.length === 0
          ? "No changes needed: every ad set is near target, still learning or cooling down."
          : `${steps.length} proposals: ${ran} ran, ${held} waiting for you, ${blocked} blocked by guardrails.`;
    }

    const report: RunReport = {
      id: `run_${started_at}`,
      started_at,
      finished_at: Date.now(),
      planner,
      model,
      summary,
      steps,
      fallback_reason,
    };
    s.lastRun = report;
    return report;
  } finally {
    s.running = false;
  }
}
