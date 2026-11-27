import "server-only";

import type {
  Approval,
  AuditEntry,
  DecisionOut,
  EngineEntity,
  EngineStats,
  EntityStatus,
  ActionKind,
  Policy,
  ProposalIn,
  SignalOut,
  VerifyReport,
} from "./types";

export const ENGINE_URL = (process.env.ENGINE_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");

const ENGINE_TOKEN = process.env.BALLAST_ENGINE_TOKEN;

export class EngineOfflineError extends Error {
  constructor(cause: unknown) {
    super(`Ballast engine is not reachable at ${ENGINE_URL}. Start it with: cd engine && cargo run --release`);
    this.name = "EngineOfflineError";
    this.cause = cause;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(ENGINE_URL + path, {
      ...init,
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        ...(ENGINE_TOKEN ? { authorization: `Bearer ${ENGINE_TOKEN}` } : {}),
        ...(init?.headers ?? {}),
      },
      signal: init?.signal ?? AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new EngineOfflineError(err);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`engine ${init?.method ?? "GET"} ${path} → ${res.status}: ${body}`);
  }
  return (await res.json()) as T;
}

const post = <T>(path: string, body: unknown) => call<T>(path, { method: "POST", body: JSON.stringify(body) });

export const engine = {
  health: () => call<{ ok: boolean }>("/health"),
  stats: () => call<EngineStats>("/v1/stats"),
  signals: (signals: SignalOut[]) => post<{ accepted: number; new_anomalies: number }>("/v1/signals", { signals }),
  decide: (proposals: ProposalIn[], record: boolean, actor: string) =>
    post<{ decisions: DecisionOut[] }>("/v1/decide", { proposals, record, actor }).then((r) => r.decisions),
  executed: (e: {
    proposal_id?: number | null;
    account_id: string;
    entity_id: string;
    kind: ActionKind;
    new_budget?: number;
    new_status?: EntityStatus;
    ok: boolean;
    detail?: string;
    actor?: string;
  }) => post<{ ok: boolean }>("/v1/executed", e),
  entities: (accountId: string) =>
    call<{ total_daily_budget: number; entities: EngineEntity[] }>(`/v1/entities?account_id=${encodeURIComponent(accountId)}`),
  getPolicy: (accountId: string) => call<Policy>(`/v1/policies/${encodeURIComponent(accountId)}`),
  putPolicy: (accountId: string, policy: Policy, actor = "user") =>
    call<Policy>(`/v1/policies/${encodeURIComponent(accountId)}`, {
      method: "PUT",
      body: JSON.stringify({ ...policy, actor }),
    }),
  approvals: (accountId: string) =>
    call<{ approvals: Approval[] }>(`/v1/approvals?account_id=${encodeURIComponent(accountId)}`).then((r) => r.approvals),
  approve: (id: number, accountId: string, actor: string) =>
    post<Approval>(`/v1/approvals/${id}/approve`, { actor, account_id: accountId }),
  reject: (id: number, accountId: string, actor: string) =>
    post<Approval>(`/v1/approvals/${id}/reject`, { actor, account_id: accountId }),
  audit: (accountId: string, limit = 30) =>
    call<{ entries: AuditEntry[] }>(`/v1/audit?account_id=${encodeURIComponent(accountId)}&limit=${limit}`).then((r) => r.entries),
  verify: () => call<VerifyReport>("/v1/audit/verify"),
};
