import { NextResponse } from "next/server";
import { z } from "zod";

import { rejectCrossSite } from "@/lib/http";
import { flushSignals, getState, sandbox } from "@/lib/state";

const Body = z.object({
  hours: z.number().int().min(1).max(24).default(1),
  spike: z.boolean().default(false),
});

export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const sim = sandbox();
  if (!sim) return NextResponse.json({ error: "Simulation is only available in sandbox mode." }, { status: 400 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.message }, { status: 400 });

  const spiked = parsed.data.spike ? sim.injectSpike() : null;
  sim.tick(parsed.data.hours);
  try {
    await flushSignals(getState());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 503 });
  }
  return NextResponse.json({ ok: true, hours: parsed.data.hours, spiked });
}
