import { NextResponse } from "next/server";

import { rejectCrossSite } from "@/lib/http";
import { draftAds } from "@/lib/launch";
import { BriefSchema } from "@/lib/schemas";

export const maxDuration = 300;

export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const body = (await req.json().catch(() => null)) as { brief?: unknown } | null;
  const parsed = BriefSchema.safeParse(body?.brief);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  try {
    return NextResponse.json(await draftAds(parsed.data));
  } catch (err) {
    return NextResponse.json({ error: `Couldn't write drafts: ${err instanceof Error ? err.message : String(err)}` }, { status: 500 });
  }
}
