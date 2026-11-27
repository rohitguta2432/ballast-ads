import "server-only";

import { NextResponse } from "next/server";

/**
 * CSRF guard for state-changing routes. Browsers send Sec-Fetch-Site and Origin;
 * a request from another site is refused. JSON content type is required, which a
 * cross-site "simple" request (no CORS preflight) cannot set.
 * Returns a response to send back, or null when the request may proceed.
 */
export function rejectCrossSite(req: Request): NextResponse | null {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return NextResponse.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
  }
  const origin = req.headers.get("origin");
  if (origin) {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = "";
    }
    if (!host || originHost !== host) {
      return NextResponse.json({ error: "Cross-site requests are not allowed." }, { status: 403 });
    }
  }
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Send Content-Type: application/json." }, { status: 415 });
  }
  return null;
}
