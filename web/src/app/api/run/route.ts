import { NextResponse } from "next/server";

import { runAutopilot } from "@/lib/agent/run";
import { EngineOfflineError } from "@/lib/engine";
import { rejectCrossSite } from "@/lib/http";

export const maxDuration = 300;

export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  try {
    const report = await runAutopilot();
    return NextResponse.json(report);
  } catch (err) {
    const status = err instanceof EngineOfflineError ? 503 : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status });
  }
}
