import { connection as dynamic, NextResponse } from "next/server";
import { z } from "zod";

import { activeConnection, clearConnection, saveConnection } from "@/lib/connection";
import { rejectCrossSite, rejectUnknownHost } from "@/lib/http";
import { probeToken } from "@/lib/meta/live";
import { GoalsSchema } from "@/lib/schemas";
import { getState, resetState, withAccountLock } from "@/lib/state";

export async function GET(req: Request) {
  await dynamic();
  const blocked = rejectUnknownHost(req);
  if (blocked) return blocked;
  return NextResponse.json(getState().connection);
}

const SaveBody = z.object({
  token: z.string().trim().min(20, "That doesn't look like a Meta access token"),
  ad_account_id: z.string().trim().regex(/^act_\d+$/, "Ad account ids look like act_1234567890"),
  account_name: z.string().trim().max(120).default(""),
  currency: z.string().trim().length(3).default("USD"),
  goals: GoalsSchema,
});

/** Save a live connection after checking the token can see that ad account. */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const parsed = SaveBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  if (activeConnection()?.source === "env") {
    return NextResponse.json({ error: "This install is configured with META_ACCESS_TOKEN env vars; change them there." }, { status: 409 });
  }
  try {
    const probe = await probeToken(parsed.data.token);
    const match = probe.accounts.find((a) => a.id === parsed.data.ad_account_id);
    if (!match) {
      return NextResponse.json({ error: `This token can't see ${parsed.data.ad_account_id}.` }, { status: 400 });
    }
    // Switch accounts only when nothing is mid-flight on the current one.
    await withAccountLock(getState().client.accountId, async () => {
      saveConnection({
        token: parsed.data.token,
        ad_account_id: match.id,
        account_name: parsed.data.account_name || match.name,
        currency: match.currency || parsed.data.currency,
        goals: parsed.data.goals,
      });
      resetState();
    });
  } catch (err) {
    return NextResponse.json({ error: `Meta rejected the token: ${err instanceof Error ? err.message : String(err)}` }, { status: 400 });
  }
  return NextResponse.json(getState().connection);
}

/** Forget the saved token and go back to the sandbox account. */
export async function DELETE(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  await withAccountLock(getState().client.accountId, async () => {
    clearConnection();
    resetState();
  });
  return NextResponse.json(getState().connection);
}
