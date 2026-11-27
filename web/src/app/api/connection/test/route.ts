import { NextResponse } from "next/server";
import { z } from "zod";

import { rejectCrossSite } from "@/lib/http";
import { probeToken } from "@/lib/meta/live";

/** Check a token against Meta's Ads MCP server and list the ad accounts it can manage. Nothing is saved. */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const parsed = z.object({ token: z.string().trim().min(20) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Paste a Meta access token." }, { status: 400 });
  try {
    return NextResponse.json(await probeToken(parsed.data.token));
  } catch (err) {
    return NextResponse.json({ error: `Meta rejected the token: ${err instanceof Error ? err.message : String(err)}` }, { status: 400 });
  }
}
