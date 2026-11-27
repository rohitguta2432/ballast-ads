import { connection, NextResponse } from "next/server";

import { buildDashboard } from "@/lib/dashboard";

export async function GET() {
  await connection();
  try {
    return NextResponse.json(await buildDashboard());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
