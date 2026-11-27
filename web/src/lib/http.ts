import "server-only";

import { NextResponse } from "next/server";

/**
 * Hosts the dashboard answers to. Anything else is refused, which stops DNS-rebinding
 * attacks (a hostile domain that resolves to 127.0.0.1 sends its own Host header).
 * Set BALLAST_ALLOWED_HOSTS (comma-separated host or host:port) when serving elsewhere.
 */
const ALLOWED_HOSTS = (process.env.BALLAST_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TRUST_PROXY = process.env.BALLAST_TRUST_PROXY === "1";

function requestHost(req: Request): string {
  const forwarded = TRUST_PROXY ? req.headers.get("x-forwarded-host") : null;
  return (forwarded ?? req.headers.get("host") ?? "").toLowerCase();
}

function hostAllowed(host: string): boolean {
  if (!host) return false;
  if (ALLOWED_HOSTS.length > 0) return ALLOWED_HOSTS.includes(host) || ALLOWED_HOSTS.includes(host.replace(/:\d+$/, ""));
  return LOCAL_HOSTNAMES.has(host.replace(/:\d+$/, ""));
}

const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 });

/** Guard for every API route, reads included: refuse unknown Host headers. */
export function rejectUnknownHost(req: Request): NextResponse | null {
  return hostAllowed(requestHost(req)) ? null : forbidden("Unknown host. Set BALLAST_ALLOWED_HOSTS to serve Ballast on this name.");
}

/**
 * Guard for state-changing routes: known Host, same-origin browser requests only,
 * and a JSON content type, which a cross-site "simple" request cannot set.
 * Returns a response to send back, or null when the request may proceed.
 */
export function rejectCrossSite(req: Request): NextResponse | null {
  const badHost = rejectUnknownHost(req);
  if (badHost) return badHost;
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return forbidden("Cross-site requests are not allowed.");
  const origin = req.headers.get("origin");
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = "";
    }
    if (originHost !== requestHost(req)) return forbidden("Cross-site requests are not allowed.");
  }
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "Send Content-Type: application/json." }, { status: 415 });
  }
  return null;
}
