import "server-only";

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Goals } from "./types";

/**
 * Which Meta ad account this Ballast install drives.
 *
 * Self-hosters connect their own account on the Account page; the token is kept in
 * `.ballast/connection.json` (file mode 0600) next to the app, never sent anywhere but
 * Meta. Environment variables (META_ACCESS_TOKEN, META_AD_ACCOUNT_ID) take priority,
 * which suits servers and CI. With neither, Ballast runs the sandbox account.
 */
export interface Connection {
  token: string;
  ad_account_id: string;
  account_name: string;
  currency: string;
  goals: Goals;
  saved_at: number;
}

const DATA_DIR = process.env.BALLAST_DATA_DIR ?? join(process.cwd(), ".ballast");
const FILE = join(DATA_DIR, "connection.json");

export const DEFAULT_GOALS: Goals = { target_cpa: 30, target_roas: 2.5 };

function envConnection(): Connection | null {
  const token = process.env.META_ACCESS_TOKEN;
  const account = process.env.META_AD_ACCOUNT_ID;
  if (!token || !account) return null;
  return {
    token,
    ad_account_id: account,
    account_name: process.env.META_ACCOUNT_NAME ?? account,
    currency: process.env.META_CURRENCY ?? "USD",
    goals: {
      target_cpa: Number(process.env.BALLAST_TARGET_CPA ?? DEFAULT_GOALS.target_cpa),
      target_roas: Number(process.env.BALLAST_TARGET_ROAS ?? DEFAULT_GOALS.target_roas),
    },
    saved_at: 0,
  };
}

function savedConnection(): Connection | null {
  if (!existsSync(FILE)) return null;
  try {
    const c = JSON.parse(readFileSync(FILE, "utf8")) as Connection;
    return c.token && c.ad_account_id ? c : null;
  } catch {
    return null;
  }
}

/** The live connection in force, and where it came from. Null means sandbox. */
export function activeConnection(): { connection: Connection; source: "env" | "saved" } | null {
  if (process.env.BALLAST_MODE === "sandbox") return null;
  const env = envConnection();
  if (env) return { connection: env, source: "env" };
  const saved = savedConnection();
  return saved ? { connection: saved, source: "saved" } : null;
}

export function saveConnection(c: Omit<Connection, "saved_at">) {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(FILE, JSON.stringify({ ...c, saved_at: Math.floor(Date.now() / 1000) }, null, 2), { mode: 0o600 });
  chmodSync(FILE, 0o600);
}

export function clearConnection() {
  rmSync(FILE, { force: true });
}

export function tokenHint(token: string) {
  return token.length > 8 ? `…${token.slice(-4)}` : "set";
}
