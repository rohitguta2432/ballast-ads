import { connection, NextResponse } from "next/server";

import { buildDashboard } from "@/lib/dashboard";
import { rejectUnknownHost } from "@/lib/http";

export async function GET(req: Request) {
  await connection();
  const blocked = rejectUnknownHost(req);
  if (blocked) return blocked;
  try {
    return NextResponse.json(await buildDashboard());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
