import "server-only";

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Launch } from "./types";

const DATA_DIR = process.env.BALLAST_DATA_DIR ?? join(process.cwd(), ".ballast");
const FILE = join(DATA_DIR, "launches.json");

function readAll(): Record<string, Launch[]> {
  if (!existsSync(FILE)) return {};
  try {
    return JSON.parse(readFileSync(FILE, "utf8")) as Record<string, Launch[]>;
  } catch (err) {
    // Keep the unreadable file for inspection instead of silently overwriting every account's launches.
    const aside = `${FILE}.corrupt-${Date.now()}`;
    renameSync(FILE, aside);
    console.error(`[ballast] ${FILE} was unreadable (${err instanceof Error ? err.message : err}); moved to ${aside}`);
    return {};
  }
}

/** Launches survive restarts so an approval made tomorrow can still create the campaign. */
export function loadLaunches(accountId: string): Launch[] {
  return readAll()[accountId] ?? [];
}

export function saveLaunches(accountId: string, launches: Launch[]) {
  const all = readAll();
  all[accountId] = launches;
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  // Write then rename, so a crash mid-write never leaves a truncated file.
  const tmp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
}
