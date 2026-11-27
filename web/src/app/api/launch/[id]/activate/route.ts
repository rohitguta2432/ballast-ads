import { NextResponse } from "next/server";

import { rejectCrossSite } from "@/lib/http";
import { proposeActivation } from "@/lib/launch";

/** Ask to turn a created campaign on. Starting spend goes through the guardrails (usually your approval). */
export async function POST(req: Request, ctx: RouteContext<"/api/launch/[id]/activate">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const { id } = await ctx.params;
  try {
    return NextResponse.json(await proposeActivation(id));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
