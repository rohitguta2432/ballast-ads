import { NextResponse } from "next/server";
import { z } from "zod";

import { engine } from "@/lib/engine";
import { rejectCrossSite } from "@/lib/http";
import { getState } from "@/lib/state";

const PolicyBody = z.object({
  mode: z.enum(["observe", "assist", "autopilot"]),
  daily_spend_cap: z.number().min(0),
  max_budget_change_pct: z.number().min(0).max(500),
  auto_approve_change_pct: z.number().min(0).max(500),
  max_entity_daily_budget: z.number().min(0),
  learning_lock: z.boolean(),
  min_hours_between_edits: z.number().min(0).max(24 * 30),
  allow_activation: z.boolean(),
  allowed_actions: z.array(z.enum(["set_budget", "set_status", "edit_targeting", "edit_creative", "create", "activate"])),
});

export async function PUT(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const parsed = PolicyBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  const accountId = getState().client.accountId;
  try {
    const saved = await engine.putPolicy(accountId, { ...parsed.data, account_id: accountId }, "you");
    return NextResponse.json(saved);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
