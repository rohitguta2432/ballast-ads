import { NextResponse } from "next/server";
import { z } from "zod";

import { engine } from "@/lib/engine";
import { rejectCrossSite } from "@/lib/http";
import { createApprovedLaunch, findLaunch, markActivated, markRejected } from "@/lib/launch";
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
      const approval = await engine.reject(id, accountId, "you");
      const launchId = approval.proposal.payload?.launch_id;
      if (launchId) markRejected(launchId);
      return NextResponse.json({ approval, executed: false });
    }

    // Same lock as autopilot runs and launches: the re-check, the Meta write and the record happen together.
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

      // Only two payload shapes may run, and each must match the approval the human saw.
      // Anything else (a payload queued by another process, a stale launch) is refused.
      const mismatch = NextResponse.json({ error: "This approval doesn't match a launch waiting on it. Nothing was run." }, { status: 409 });

      // A new campaign: create campaign, ad set, creative and ad (all paused).
      if (p.payload?.type === "launch") {
        const launch = findLaunch(p.payload.launch_id);
        if (!launch) return NextResponse.json({ error: "That launch is no longer on this server. Create it again." }, { status: 410 });
        if (p.kind !== "create" || launch.approval_id !== id || launch.status !== "needs_approval") return mismatch;
        const approval = await engine.approve(id, accountId, "you");
        await createApprovedLaunch(launch, id);
        const ok = Boolean(launch.ad_id); // every object was created
        return NextResponse.json(
          { approval, executed: ok, detail: ok ? `Created paused campaign for ${launch.brief.product}` : launch.steps.find((x) => !x.ok)?.error },
          { status: ok ? 200 : 502 },
        );
      }

      if (p.payload?.type === "tool") {
        const launch = p.payload.launch_id ? findLaunch(p.payload.launch_id) : undefined;
        const bound =
          p.kind === "activate" &&
          p.payload.tool === "ads_activate_entity" &&
          p.payload.args.entity_id === p.entity_id &&
          Object.keys(p.payload.args).length === 1 &&
          launch?.approval_id === id &&
          launch.status === "activation_pending" &&
          launch.campaign_id === p.entity_id;
        if (!bound) return mismatch;
      }

      const approval = await engine.approve(id, accountId, "you");
      let result: { ok: boolean; detail: string };
      try {
        if (p.payload?.type === "tool") {
          // Run exactly the Meta MCP call that was approved.
          await s.client.callTool(p.payload.tool, p.payload.args);
          result = { ok: true, detail: `${p.entity_name ?? p.entity_id}: ${p.payload.tool} done` };
        } else {
          result = await s.client.updateEntity(p.entity_id, { daily_budget: p.new_budget, status: p.new_status });
        }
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
      if (result.ok && p.payload?.type === "tool" && p.payload.launch_id) markActivated(p.payload.launch_id);
      if (!result.ok) return NextResponse.json({ error: result.detail, approval }, { status: 502 });
      return NextResponse.json({ approval, executed: true, detail: result.detail });
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
