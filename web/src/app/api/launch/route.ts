import { NextResponse } from "next/server";
import { z } from "zod";

import { EngineOfflineError } from "@/lib/engine";
import { rejectCrossSite } from "@/lib/http";
import { proposeLaunch } from "@/lib/launch";
import { BriefSchema, DraftSchema } from "@/lib/schemas";

export const maxDuration = 120;

/** Propose a new campaign. The guardrails decide; if allowed it is created on Meta, paused. */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const parsed = z.object({ brief: BriefSchema, draft: DraftSchema }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  try {
    return NextResponse.json(await proposeLaunch(parsed.data.brief, parsed.data.draft));
  } catch (err) {
    const status = err instanceof EngineOfflineError ? 503 : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status });
  }
}
