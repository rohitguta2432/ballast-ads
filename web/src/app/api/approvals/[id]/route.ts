import { NextResponse } from "next/server";
import { z } from "zod";

import { engine } from "@/lib/engine";
import { rejectCrossSite } from "@/lib/http";
import { getState, withAccountLock } from "@/lib/state";

const Body = z.object({ action: z.enum(["approve", "reject"]) });

export async function POST(req: Request, ctx: RouteContext<"/api/approvals/[id]">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const { id: rawId } = await ctx.params;
  const id = Number(rawId);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!Number.isInteger(id) || !parsed.success) {
    return NextResponse.json({ error: "Expected { action: 'approve' | 'reject' } and a numeric id." }, { status: 400 });
  }
  const s = getState();
  const accountId = s.client.accountId;

  try {
    if (parsed.data.action === "reject") {
      // Scoped to this dashboard's account; the engine refuses ids from other accounts.
      return NextResponse.json({ approval: await engine.reject(id, accountId, "you"), executed: false });
    }

    // Same lock as autopilot runs: the re-check, the Meta write and the record happen together.
    return await withAccountLock(accountId, async () => {
      const pending = (await engine.approvals(accountId)).find((a) => a.id === id);
      if (!pending) return NextResponse.json({ error: `Approval ${id} is not pending.` }, { status: 404 });
      const p = pending.proposal;

      // The account may have changed since this was held. Refuse if the budget moved...
      if (p.kind === "set_budget" && p.current_budget !== undefined) {
        const live = (await s.client.listEntities()).find((e) => e.id === p.entity_id);
        if (live && Math.abs(live.daily_budget - p.current_budget) > 0.005) {
          return NextResponse.json(
            { error: `The budget changed since this was proposed (now ${live.daily_budget}, was ${p.current_budget}). Run autopilot again.` },
            { status: 409 },
          );
        }
      }
      // ...or if it would now break a hard limit.
      const [recheck] = await engine.decide([p], false, "you");
      if (recheck.verdict === "deny") {
        return NextResponse.json({ error: `Can't run this any more: ${recheck.reasons.map((r) => r.message).join(" ")}` }, { status: 409 });
      }

      const approval = await engine.approve(id, accountId, "you");
      let result: { ok: boolean; detail: string };
      try {
        result = await s.client.updateEntity(p.entity_id, { daily_budget: p.new_budget, status: p.new_status });
      } catch (err) {
        result = { ok: false, detail: `Meta write failed: ${err instanceof Error ? err.message : String(err)}` };
      }
      await engine.executed({
        proposal_id: id,
        account_id: p.account_id,
        entity_id: p.entity_id,
        kind: p.kind,
        new_budget: p.new_budget,
        new_status: p.new_status,
        ok: result.ok,
        detail: result.detail,
        actor: "you",
      });
      if (!result.ok) return NextResponse.json({ error: result.detail, approval }, { status: 502 });
      return NextResponse.json({ approval, executed: true, detail: result.detail });
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
