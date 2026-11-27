import { connection, NextResponse } from "next/server";

import { rejectUnknownHost } from "@/lib/http";
import { getState } from "@/lib/state";

export async function GET(req: Request) {
  await connection();
  const blocked = rejectUnknownHost(req);
  if (blocked) return blocked;
  try {
    return NextResponse.json({ pages: await getState().client.listPages() });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
